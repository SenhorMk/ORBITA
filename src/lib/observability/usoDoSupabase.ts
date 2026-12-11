/**
 * Medição interna das chamadas ao Supabase (plano de otimização, T14).
 *
 * Embrulha o `fetch` do cliente e agrega, por processo, quantas chamadas cada
 * tabela/RPC recebeu, quanto tempo levaram e quantos bytes voltaram. A cada
 * `intervaloMs` (na chamada seguinte, sem timer) emite uma linha de log
 * `supabase.uso` e zera. Nada vai para o banco, nada aparece para o cliente.
 *
 * O recurso é só o nome da tabela, RPC ou serviço: sem query string, sem IDs,
 * sem organização. Bytes são os do corpo já descomprimido, uma estimativa
 * local; o faturamento oficial continua sendo o do painel do Supabase.
 */
import { logger } from './logger';

export interface ResumoDoRecurso {
  readonly chamadas: number;
  readonly erros: number;
  readonly status429: number;
  readonly status5xx: number;
  readonly bytes: number;
  readonly msP50: number;
  readonly msP95: number;
  readonly msMax: number;
}

export interface UsoDoSupabase {
  readonly origem: string;
  readonly janelaMs: number;
  readonly totalChamadas: number;
  readonly totalBytes: number;
  readonly recursos: Readonly<Record<string, ResumoDoRecurso>>;
}

interface Acumulado {
  chamadas: number;
  erros: number;
  status429: number;
  status5xx: number;
  bytes: number;
  duracoes: number[];
  msMax: number;
}

/** Amostra de durações guardada por recurso; acima disso as mais antigas saem. */
const AMOSTRAS_POR_RECURSO = 200;
/** Teto de recursos distintos por janela, para a linha de log não crescer sem limite. */
const MAXIMO_DE_RECURSOS = 80;

/** `GET rest:pedidos`, `POST rpc:reivindicar_geracao_ai_first`, `GET storage`... */
export function recursoDaUrl(metodo: string, url: string): string {
  let caminho: string;
  try {
    caminho = new URL(url).pathname;
  } catch {
    return `${metodo} outro`;
  }
  const rpc = /^\/rest\/v1\/rpc\/([A-Za-z0-9_]+)/u.exec(caminho);
  if (rpc) return `${metodo} rpc:${rpc[1]}`;
  const tabela = /^\/rest\/v1\/([A-Za-z0-9_]+)/u.exec(caminho);
  if (tabela) return `${metodo} rest:${tabela[1]}`;
  const servico = /^\/(storage|auth|functions|realtime)\/v1\b/u.exec(caminho);
  return `${metodo} ${servico ? servico[1] : 'outro'}`;
}

function percentil(ordenadas: readonly number[], p: number): number {
  if (ordenadas.length === 0) return 0;
  return ordenadas[Math.min(ordenadas.length - 1, Math.floor((p / 100) * ordenadas.length))];
}

export function criarMedidorDoSupabase(opcoes: {
  readonly origem: string;
  readonly intervaloMs?: number;
  readonly agora?: () => number;
  readonly emitir?: (uso: UsoDoSupabase) => void;
  readonly fetchBase?: typeof fetch;
}) {
  const intervaloMs = opcoes.intervaloMs ?? 60_000;
  const agora = opcoes.agora ?? Date.now;
  const emitir = opcoes.emitir ?? ((uso: UsoDoSupabase) => logger.info('supabase.uso', { subsystem: 'database', ...uso }));
  const fetchBase = opcoes.fetchBase ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let inicio = agora();
  let acumulados = new Map<string, Acumulado>();

  function acumulado(recurso: string): Acumulado {
    const chave = acumulados.has(recurso) || acumulados.size < MAXIMO_DE_RECURSOS ? recurso : 'outros';
    let a = acumulados.get(chave);
    if (!a) {
      a = { chamadas: 0, erros: 0, status429: 0, status5xx: 0, bytes: 0, duracoes: [], msMax: 0 };
      acumulados.set(chave, a);
    }
    return a;
  }

  function resumir(): UsoDoSupabase {
    const recursos: Record<string, ResumoDoRecurso> = {};
    let totalChamadas = 0;
    let totalBytes = 0;
    for (const [recurso, a] of acumulados) {
      const ordenadas = [...a.duracoes].sort((x, y) => x - y);
      recursos[recurso] = {
        chamadas: a.chamadas, erros: a.erros, status429: a.status429, status5xx: a.status5xx, bytes: a.bytes,
        msP50: percentil(ordenadas, 50), msP95: percentil(ordenadas, 95), msMax: a.msMax,
      };
      totalChamadas += a.chamadas;
      totalBytes += a.bytes;
    }
    return { origem: opcoes.origem, janelaMs: agora() - inicio, totalChamadas, totalBytes, recursos };
  }

  /** Emite e zera a janela, se houve chamadas. */
  function despejar() {
    if (acumulados.size > 0) {
      try { emitir(resumir()); } catch { /* medição nunca derruba a chamada */ }
    }
    acumulados = new Map();
    inicio = agora();
  }

  function registrar(recurso: string, ms: number, status: number | null) {
    if (agora() - inicio >= intervaloMs) despejar();
    const a = acumulado(recurso);
    a.chamadas++;
    if (status === null || status >= 400) a.erros++;
    if (status === 429) a.status429++;
    if (status !== null && status >= 500) a.status5xx++;
    a.duracoes.push(ms);
    if (a.duracoes.length > AMOSTRAS_POR_RECURSO) a.duracoes.shift();
    a.msMax = Math.max(a.msMax, ms);
  }

  const fetchMedido: typeof fetch = async (entrada, init) => {
    const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
    const metodo = (init?.method ?? (entrada instanceof Request ? entrada.method : 'GET')).toUpperCase();
    const recurso = recursoDaUrl(metodo, url);
    const comeco = agora();
    let resposta: Response;
    try {
      resposta = await fetchBase(entrada, init);
    } catch (erro) {
      registrar(recurso, agora() - comeco, null);
      throw erro;
    }
    registrar(recurso, agora() - comeco, resposta.status);
    // Tamanho do corpo sem atrasar quem chamou; falha na leitura só deixa de contar.
    if (resposta.body) {
      void resposta.clone().arrayBuffer()
        .then((corpo) => { acumulado(recurso).bytes += corpo.byteLength; })
        .catch(() => undefined);
    }
    return resposta;
  };

  return { fetch: fetchMedido, despejar, resumir };
}

/**
 * O `fetch` medido para um cliente do servidor, ou `undefined` (o padrão do
 * supabase-js) quando `ORBITA_MEDIR_SUPABASE=false`.
 */
export function fetchMedidoDoSupabase(origem: string, ambiente: Readonly<Record<string, string | undefined>> = process.env) {
  if (ambiente.ORBITA_MEDIR_SUPABASE === 'false') return undefined;
  return criarMedidorDoSupabase({ origem }).fetch;
}
