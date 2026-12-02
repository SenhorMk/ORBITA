import type { ResultadoAcao } from './contratoAcoes';

/** Resposta de uma rota do painel chamada pelo assistente. */
export type RespostaDaRota = { status: number; corpo: Record<string, unknown> | null };

/** Traduz a resposta da rota do painel em recibo, sem repassar texto técnico do provedor. */
export function estadoDaRota(resposta: RespostaDaRota): Pick<ResultadoAcao, 'estado' | 'detalhe'> {
  const corpo = resposta.corpo ?? {};
  const erro = typeof corpo.error === 'string' ? corpo.error.slice(0, 300) : undefined;
  const aviso = typeof corpo.warning === 'string' ? corpo.warning.slice(0, 300) : undefined;
  if (resposta.status >= 200 && resposta.status < 300 && corpo.success !== false) return { estado: 'aplicado', detalhe: aviso };
  if (corpo.reconciliacao || resposta.status === 502 || resposta.status === 504 || resposta.status >= 500) {
    return { estado: 'indeterminado', detalhe: erro ?? 'O Bling não confirmou. Confira no Bling antes de repetir.' };
  }
  return { estado: 'recusado', detalhe: erro };
}
