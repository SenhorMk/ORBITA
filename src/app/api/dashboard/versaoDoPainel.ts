import { createHash } from 'node:crypto';

/**
 * ETag do `GET /api/dashboard` (plano de otimização do banco, T06).
 *
 * A versão vem de `versao_do_painel` (database/109), que sobe a cada escrita em
 * pedidos, produtos, clientes, categorias ou documentos fiscais da organização.
 * O navegador guarda a última resposta e manda `If-None-Match`; se a versão não
 * mudou, a rota responde 304 depois de autorizar, sem reler as tabelas.
 *
 * A ETag também muda a cada `BALDE_MS`: as fotos vão em URLs assinadas por 1 h
 * e as estatísticas dependem da data, então uma resposta guardada nunca passa
 * de 15 minutos. Organização e ator entram na ETag porque o cache do navegador
 * é por URL: trocar de organização ou de conta nunca casa com a anterior.
 */
export const BALDE_MS = 15 * 60_000;

export interface LeitorDeVersao {
  rpc(nome: 'versao_do_painel', args: { p_org: string }): PromiseLike<{ data: unknown; error: unknown }>;
}

/** A versão, ou `null` se a RPC falhou ou ainda não existe (migration não aplicada): aí a rota segue sem ETag. */
export async function lerVersaoDoPainel(banco: LeitorDeVersao, organizacaoId: string): Promise<string | null> {
  try {
    const { data, error } = await banco.rpc('versao_do_painel', { p_org: organizacaoId });
    if (error) return null;
    if (typeof data === 'number' && Number.isSafeInteger(data) && data >= 0) return String(data);
    if (typeof data === 'string' && /^\d+$/u.test(data)) return data;
    return null;
  } catch {
    return null;
  }
}

export function etagDoPainel(escopo: { organizationId: string; actorId: string }, versao: string, agora = Date.now()): string {
  const balde = Math.floor(agora / BALDE_MS);
  const resumo = createHash('sha256').update(`${escopo.organizationId}:${escopo.actorId}:${versao}:${balde}`).digest('hex');
  return `W/"painel-${resumo.slice(0, 32)}"`;
}

/** `If-None-Match` pode trazer uma lista, ou `*`. */
export function casaComIfNoneMatch(cabecalho: string | null, etag: string): boolean {
  if (!cabecalho) return false;
  return cabecalho.split(',').some((parte) => {
    const valor = parte.trim();
    return valor === '*' || valor === etag || `W/${valor}` === etag || valor === etag.replace(/^W\//u, '');
  });
}

/** Guarda no navegador só para revalidar; nunca em cache compartilhado. */
export const CACHE_DO_PAINEL = 'private, no-cache';
