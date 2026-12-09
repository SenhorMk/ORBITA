import { z } from 'zod';
import { logger } from '../../lib/observability/logger';

/**
 * Trava do número dedicado do WhatsApp.
 *
 * O celular da loja tem dois números: o pessoal e o dedicado ao Portal. O bot
 * só pode atender no dedicado. Antes de cada passada na inbox do WhatsApp, o
 * worker pergunta à Evolution qual número está conectado à instância; se não
 * for exatamente o dedicado (ou se não der para saber), a inbox fica parada.
 * Falha fechada: na dúvida, o bot não responde ninguém por esse canal.
 * O número nunca vai para log; só o motivo.
 */

const apenasDigitos = (valor: string) => valor.replace(/\D/gu, '');

export const ConfiguracaoDoNumeroDedicado = z.object({
  HAUX_BOT_WHATSAPP_INBOX: z.coerce.number().int().positive(),
  /** O número dedicado completo, com DDI e DDD (ex.: 55 + DDD + número). */
  HAUX_BOT_WHATSAPP_NUMERO: z.string().transform(apenasDigitos).pipe(z.string().regex(/^\d{12,15}$/u)),
  EVOLUTION_API_URL: z.string().url().transform((u) => u.replace(/\/+$/u, '')),
  EVOLUTION_INSTANCIA: z.string().regex(/^[\w-]{3,80}$/u),
  EVOLUTION_API_KEY: z.string().min(16),
});
export type ConfiguracaoDoNumeroDedicado = z.output<typeof ConfiguracaoDoNumeroDedicado>;

/**
 * Lida da configuração do worker. Toda inbox além da principal (o site) precisa
 * ser a inbox do WhatsApp com a trava configurada: uma inbox extra sem trava
 * impede o bot de iniciar, em vez de responder num número qualquer.
 */
export function lerTravaDoNumero(env: Readonly<Record<string, string | undefined>>, inboxes: readonly number[], principal: number) {
  const extras = inboxes.filter((i) => i !== principal);
  if (extras.length === 0) return { _tag: 'SemWhatsApp' } as const;
  const lida = ConfiguracaoDoNumeroDedicado.safeParse(env);
  if (!lida.success) return { _tag: 'Invalida', campos: lida.error.issues.map((i) => i.path.join('.')) } as const;
  if (extras.some((i) => i !== lida.data.HAUX_BOT_WHATSAPP_INBOX)) return { _tag: 'Invalida', campos: ['HAUX_BOT_INBOXES'] } as const;
  return { _tag: 'Configurada', valor: lida.data } as const;
}

const Instancia = z.object({
  name: z.string(),
  connectionStatus: z.string().optional(),
  ownerJid: z.string().nullish(),
}).passthrough();

/** Só o número conectado, exatamente igual ao dedicado, com a sessão aberta. */
export function ehNumeroDedicado(instancia: unknown, nome: string, dedicado: string): boolean {
  const lida = Instancia.safeParse(instancia);
  if (!lida.success || lida.data.name !== nome || lida.data.connectionStatus !== 'open') return false;
  const conectado = apenasDigitos((lida.data.ownerJid ?? '').split('@')[0]);
  return conectado.length > 0 && conectado === dedicado;
}

export type MotivoDaTrava = 'dedicado' | 'outro_numero' | 'evolution_indisponivel';

/**
 * Verificador com cache curto (o número não muda a cada 2 s). Resultado
 * negativo não é guardado: assim que o número certo volta, a inbox volta.
 */
export function criarVerificadorDoNumero(config: ConfiguracaoDoNumeroDedicado, opcoes: { fetchImpl?: typeof fetch; ttlMs?: number; agora?: () => number } = {}) {
  const buscar = opcoes.fetchImpl ?? fetch;
  const ttl = opcoes.ttlMs ?? 30_000;
  const agora = opcoes.agora ?? Date.now;
  let confirmadoEm: number | null = null;
  let ultimo: MotivoDaTrava | null = null;

  async function consultar(): Promise<MotivoDaTrava> {
    try {
      const url = `${config.EVOLUTION_API_URL}/instance/fetchInstances?instanceName=${encodeURIComponent(config.EVOLUTION_INSTANCIA)}`;
      const resposta = await buscar(url, { headers: { apikey: config.EVOLUTION_API_KEY }, signal: AbortSignal.timeout(5000) });
      if (!resposta.ok) return 'evolution_indisponivel';
      const corpo: unknown = await resposta.json();
      const lista = Array.isArray(corpo) ? corpo : [];
      return lista.some((i) => ehNumeroDedicado(i, config.EVOLUTION_INSTANCIA, config.HAUX_BOT_WHATSAPP_NUMERO)) ? 'dedicado' : 'outro_numero';
    } catch {
      return 'evolution_indisponivel';
    }
  }

  return async function podeAtenderNoWhatsApp(): Promise<boolean> {
    if (confirmadoEm !== null && agora() - confirmadoEm < ttl) return true;
    const motivo = await consultar();
    if (motivo !== ultimo) {
      if (motivo === 'dedicado') logger.info('haux.whatsapp.numero', { subsystem: 'provider', motivo });
      else logger.warn('haux.whatsapp.numero', { subsystem: 'provider', motivo });
      ultimo = motivo;
    }
    confirmadoEm = motivo === 'dedicado' ? agora() : null;
    return motivo === 'dedicado';
  };
}
