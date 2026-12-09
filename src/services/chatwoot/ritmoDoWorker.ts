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
