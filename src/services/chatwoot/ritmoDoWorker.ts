/**
 * Ritmo do worker do bot quando não há trabalho.
 *
 * Cada passada ociosa custa várias chamadas ao Supabase (renovação por inbox,
 * escalonamento, reivindicações, triagem). Com pausa fixa de 2 s eram milhares
 * por dia sem nenhuma conversa. A pausa dobra a cada passada vazia até o teto
 * e volta ao início assim que aparece trabalho.
 *
 * O teto fica bem abaixo dos 30 s de `pronto_ate` que `renovar_worker_ai_first`
 * concede (database/98_ai_first_worker.sql), então o runtime continua pronto
 * entre uma passada e outra.
 */
export const PAUSA_OCIOSA_INICIAL_MS = 2_000;
export const PAUSA_OCIOSA_MAXIMA_MS = 10_000;

export function proximaPausaOciosa(anterior: number | null): number {
  if (anterior === null) return PAUSA_OCIOSA_INICIAL_MS;
  return Math.min(PAUSA_OCIOSA_MAXIMA_MS, Math.max(PAUSA_OCIOSA_INICIAL_MS, anterior * 2));
}

/**
 * Varia a pausa em ±20% para os workers não acordarem todos no mesmo instante
 * depois de um reinício ou de uma falha do banco (plano de otimização, T11).
 */
export function comVariacao(ms: number, aleatorio: () => number = Math.random): number {
  return Math.round(ms * (0.8 + 0.4 * aleatorio()));
}

/**
 * Executa no máximo uma vez a cada `intervaloMs`; nas outras chamadas devolve
 * `seAdiado` sem ir ao banco. Falha não conta como execução: a próxima chamada
 * tenta de novo.
 *
 * Usado no reaper de leases (`liberar_leases_expirados_outbox`), que cada
 * worker chamava a cada passada, inclusive ociosa. Ele só recupera leases
 * vencidas (60–120 s de TTL), então rodar a cada 30 s não muda a recuperação
 * de forma relevante e corta a maior parte das chamadas.
 */
export function espacar<T>(
  executar: () => Promise<T>,
  intervaloMs: number,
  seAdiado: T,
  agora: () => number = Date.now,
): () => Promise<T> {
  let ultima = -Infinity;
  return async () => {
    if (agora() - ultima < intervaloMs) return seAdiado;
    const resultado = await executar();
    ultima = agora();
    return resultado;
  };
}

/** Intervalo do reaper de leases da outbox em cada worker. */
export const INTERVALO_DO_REAPER_MS = 30_000;

/** Intervalo mínimo entre renovações de `pronto_ate` (30 s no banco) enquanto o worker segue pronto. */
export const INTERVALO_DA_RENOVACAO_MS = 5_000;

const RENOVACOES = new Set(['renovar_worker_ai_first', 'renovar_worker_ai_first_inbox']);

type ArgumentosDoRpc = Record<string, string | number | boolean | null>;

export interface BancoComRpc {
  rpc(nome: string, args: ArgumentosDoRpc): PromiseLike<{ data: unknown; error: unknown }>;
}

/**
 * Espaça `renovar_worker_ai_first` enquanto o worker continua pronto.
 *
 * Com trabalho a passada repete a cada 100 ms, e cada uma renovava o runtime
 * (uma chamada por inbox). A renovação só precisa manter `pronto_ate` (30 s)
 * no futuro; toda reivindicação e conclusão confere `ativo` e `pronto_ate` no
 * banco, então desligar o runtime continua valendo na hora. Renovar como não
 * pronto (`p_pronto=false`) nunca é adiado, e qualquer resposta diferente de
 * `true` zera o espaçamento.
 */
export function renovacaoEspacada(banco: BancoComRpc, intervaloMs = INTERVALO_DA_RENOVACAO_MS,
  agora: () => number = Date.now): BancoComRpc {
  const confirmadaEm = new Map<string, number>();
  return {
    async rpc(nome, args) {
      if (!RENOVACOES.has(nome)) return banco.rpc(nome, args);
      // Por inbox: uma inbox que deixa de estar pronta renova como não pronta na hora.
      const chave = `${nome}:${String(args.p_inbox ?? '')}`;
      if (args.p_pronto === true && agora() - (confirmadaEm.get(chave) ?? -Infinity) < intervaloMs) {
        return { data: true, error: null };
      }
      confirmadaEm.delete(chave);
      const resposta = await banco.rpc(nome, args);
      if (args.p_pronto === true && !resposta.error && resposta.data === true) confirmadaEm.set(chave, agora());
      return resposta;
    },
  };
}

/**
 * Guarda por `validadeMs` o último resultado não nulo de `ler`. Nulo (escopo não
 * verificado, conexão ausente) e erro não ficam guardados: a próxima chamada
 * tenta de novo. Chamadas simultâneas compartilham a mesma leitura.
 *
 * Usado para a resolução do adaptador do Chatwoot (membros, credenciais e
 * conexão), que o worker repetia a cada passada para cada inbox. A autorização
 * de verdade continua nas RPCs de conclusão, que revalidam tudo no banco.
 */
export function guardarPorTempo<T>(
  ler: () => Promise<T | null>,
  validadeMs: number,
  agora: () => number = Date.now,
): () => Promise<T | null> {
  let guardado: { readonly valor: T; readonly ate: number } | null = null;
  let emVoo: Promise<T | null> | null = null;
  return async () => {
    if (guardado && agora() < guardado.ate) return guardado.valor;
    if (emVoo) return emVoo;
    emVoo = (async () => {
      try {
        const valor = await ler();
        guardado = valor === null ? null : { valor, ate: agora() + validadeMs };
        return valor;
      } finally {
        emVoo = null;
      }
    })();
    return emVoo;
  };
}
