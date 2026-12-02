import crypto from 'crypto';
import { z } from 'zod';

/**
 * Proposta de ação do assistente, assinada pelo servidor.
 *
 * A prévia é montada no servidor e devolvida ao painel como um token. Na
 * confirmação o painel devolve só o token: o servidor confere a assinatura
 * (HMAC-SHA256), a organização, a pessoa e a validade antes de executar.
 * O navegador nunca escolhe pedidos, contatos ou valores; só pode confirmar
 * exatamente o que o servidor preparou.
 *
 * A chave vem de `ENCRYPTION_KEY` derivada por HKDF com um rótulo próprio,
 * então um token do assistente não serve para nenhum outro uso da chave.
 */
export const VALIDADE_DA_PROPOSTA_MS = 10 * 60_000;

const envelope = z.object({
  v: z.literal(1),
  org: z.string().uuid(),
  ator: z.string().uuid(),
  expira: z.number().int().positive(),
  nonce: z.string().min(16).max(64),
  conteudo: z.unknown(),
}).strict();

function chave(): Buffer {
  const hex = process.env.ENCRYPTION_KEY;
  if (!hex || !/^[0-9a-f]{64}$/iu.test(hex)) throw new Error('Chave de assinatura indisponível.');
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(hex, 'hex'), Buffer.alloc(0), 'orbita-assistente-acoes-v1', 32));
}

function assinatura(corpo: string): string {
  return crypto.createHmac('sha256', chave()).update(corpo).digest('base64url');
}

export type Assinante = { readonly organizationId: string; readonly actorId: string };

/** Assina o conteúdo para esta organização e pessoa, com validade curta. */
export function assinarProposta(escopo: Assinante, conteudo: unknown, agora = Date.now()): { token: string; expiraEm: string } {
  const expira = agora + VALIDADE_DA_PROPOSTA_MS;
  const corpo = Buffer.from(JSON.stringify({
    v: 1, org: escopo.organizationId, ator: escopo.actorId, expira,
    nonce: crypto.randomBytes(16).toString('hex'), conteudo,
  })).toString('base64url');
  return { token: corpo + '.' + assinatura(corpo), expiraEm: new Date(expira).toISOString() };
}

export type VerificacaoDeProposta =
  | { readonly _tag: 'valida'; readonly conteudo: unknown; readonly nonce: string }
  | { readonly _tag: 'invalida' | 'expirada' | 'de_outra_pessoa' };

/** Confere assinatura (em tempo constante), dono e validade. Falha fechada. */
export function verificarProposta(escopo: Assinante, token: string, agora = Date.now()): VerificacaoDeProposta {
  const partes = token.split('.');
  if (partes.length !== 2 || !partes[0] || !partes[1] || token.length > 200_000) return { _tag: 'invalida' };
  const [corpo, recebida] = partes;
  let esperada: Buffer;
  try {
    esperada = Buffer.from(assinatura(corpo));
  } catch {
    return { _tag: 'invalida' };
  }
  const dada = Buffer.from(recebida);
  if (dada.length !== esperada.length || !crypto.timingSafeEqual(dada, esperada)) return { _tag: 'invalida' };
  let dados: z.infer<typeof envelope>;
  try {
    const parsed = envelope.safeParse(JSON.parse(Buffer.from(corpo, 'base64url').toString('utf8')));
    if (!parsed.success) return { _tag: 'invalida' };
    dados = parsed.data;
  } catch {
    return { _tag: 'invalida' };
  }
  if (dados.org !== escopo.organizationId || dados.ator !== escopo.actorId) return { _tag: 'de_outra_pessoa' };
  if (dados.expira <= agora) return { _tag: 'expirada' };
  return { _tag: 'valida', conteudo: dados.conteudo, nonce: dados.nonce };
}
