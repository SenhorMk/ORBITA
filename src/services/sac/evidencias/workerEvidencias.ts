import crypto from 'node:crypto';
import { z } from 'zod';

import { logger, sanitizeErrorForLog } from '../../../lib/observability/logger';
import { esperar } from '../../chatwoot/workerInboxChatwoot';

import { criarAntivirusClamav } from './antivirusClamav';
import { baixarComPolitica, origemDe } from './baixadorSeguro';
import { consumirEvidenciasUmaVez, type DependenciasDoConsumidor, type PortaDoConsumidorEvidencias } from './consumidorEvidencias';
import { conferirImagem, TAMANHO_MAXIMO_DA_EVIDENCIA } from './imagemDaEvidencia';

/**
 * Configuração do worker de evidências (MSG-016). Começa desligado: sem
 * `SAC_EVIDENCIAS_WORKER_ENABLED=true` as fotos ficam em quarentena, visíveis
 * como "em verificação" no cockpit. Ligado, exige o antivírus: não existe modo
 * sem scanner, nem scanner falso que diga "limpo".
 */
const vazioEhAusente = (v: unknown) => (v === '' ? undefined : v);

const ConfiguracaoSchema = z.object({
  SAC_EVIDENCIAS_WORKER_ENABLED: z.enum(['true', 'false']).default('false'),
  SAC_EVIDENCIAS_CLAMAV_HOST: z.preprocess(vazioEhAusente, z.string().min(1).max(255).optional()),
  SAC_EVIDENCIAS_CLAMAV_PORT: z.coerce.number().int().min(1).max(65_535).default(3310),
  SAC_EVIDENCIAS_ORIGENS_EXTRAS: z.preprocess(vazioEhAusente, z.string().max(2000).optional()),
  // Só o laboratório: o Chatwoot local responde em 127.0.0.1.
  SAC_EVIDENCIAS_PERMITIR_REDE_PRIVADA: z.enum(['true', 'false']).default('false'),
  SAC_EVIDENCIAS_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(15_000),
  SAC_EVIDENCIAS_LEASE_SECONDS: z.coerce.number().int().min(30).max(600).default(120),
  SAC_EVIDENCIAS_BATCH: z.coerce.number().int().min(1).max(20).default(5),
  SAC_EVIDENCIAS_POLL_MS: z.coerce.number().int().min(100).max(60_000).default(2_000),
  SAC_EVIDENCIAS_IDLE_MAX_MS: z.coerce.number().int().min(100).max(60_000).default(15_000),
});

export interface ConfiguracaoDoWorkerEvidencias {
  readonly ligado: boolean;
  readonly dependencias: DependenciasDoConsumidor | null;
  readonly origensExtras: ReadonlySet<string>;
  readonly leaseSegundos: number;
  readonly lote: number;
  readonly pollMs: number;
  readonly ociosoMaxMs: number;
}

/** Cada origem extra tem de ser só a origem (`https://host[:porta]`), sem caminho. */
export function lerOrigensExtras(texto: string | undefined): ReadonlySet<string> {
  const origens = new Set<string>();
  for (const parte of (texto ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
    const url = URL.canParse(parte) ? new URL(parte) : null;
    const origem = url === null ? null : origemDe(url);
    if (origem === null || origem !== parte.replace(/\/$/u, '')) throw new Error('SAC_EVIDENCIAS_ORIGENS_EXTRAS aceita só origens http(s), sem caminho.');
    origens.add(origem);
  }
  return origens;
}

export function lerConfiguracaoDoWorkerEvidencias(ambiente: Readonly<Record<string, string | undefined>>): ConfiguracaoDoWorkerEvidencias {
  const lido = ConfiguracaoSchema.safeParse(ambiente);
  if (!lido.success) {
    throw new Error(`Configuração do worker de evidências inválida: ${lido.error.issues.map((i) => i.path.join('.')).join(', ')}.`);
  }
  const c = lido.data;
  const ligado = c.SAC_EVIDENCIAS_WORKER_ENABLED === 'true';
  const origensExtras = lerOrigensExtras(c.SAC_EVIDENCIAS_ORIGENS_EXTRAS);
  let dependencias: DependenciasDoConsumidor | null = null;
  if (ligado) {
    if (!c.SAC_EVIDENCIAS_CLAMAV_HOST) throw new Error('Worker de evidências ligado sem SAC_EVIDENCIAS_CLAMAV_HOST: sem antivírus, nenhuma foto sai da quarentena.');
    const politica = {
      permitirRedePrivada: c.SAC_EVIDENCIAS_PERMITIR_REDE_PRIVADA === 'true',
      bytesMaximos: TAMANHO_MAXIMO_DA_EVIDENCIA,
      timeoutMs: c.SAC_EVIDENCIAS_TIMEOUT_MS,
      saltosMaximos: 3,
    };
    dependencias = {
      antivirus: criarAntivirusClamav({ host: c.SAC_EVIDENCIAS_CLAMAV_HOST, porta: c.SAC_EVIDENCIAS_CLAMAV_PORT, timeoutMs: c.SAC_EVIDENCIAS_TIMEOUT_MS }),
      conferir: conferirImagem,
      baixar: (url, origensPermitidas) => baixarComPolitica(url, { ...politica, origensPermitidas }),
    };
  }
  return {
    ligado,
    dependencias,
    origensExtras,
    // Download, antivírus e gravação, cada um com o seu prazo, mais a folga para gravar o desfecho.
    leaseSegundos: Math.max(c.SAC_EVIDENCIAS_LEASE_SECONDS, Math.ceil((3 * c.SAC_EVIDENCIAS_TIMEOUT_MS) / 1000) + 15),
    lote: c.SAC_EVIDENCIAS_BATCH,
    pollMs: c.SAC_EVIDENCIAS_POLL_MS,
    ociosoMaxMs: Math.max(c.SAC_EVIDENCIAS_IDLE_MAX_MS, c.SAC_EVIDENCIAS_POLL_MS),
  };
}

/** O laço do processo, como o dos outros workers: polling com trabalho, recuo sem trabalho ou com o banco fora. */
export async function executarWorkerEvidencias(
  porta: PortaDoConsumidorEvidencias,
  configuracao: ConfiguracaoDoWorkerEvidencias,
  sinal: AbortSignal,
  aoBater: () => void = () => {},
): Promise<void> {
  const { dependencias } = configuracao;
  if (!configuracao.ligado || dependencias === null) {
    logger.warn('sac.evidencia.worker_desligado', { subsystem: 'queue' });
    return;
  }
  const workerId = `evidencias-worker_${crypto.randomUUID()}`;
  logger.info('sac.evidencia.worker_iniciado', { subsystem: 'queue', workerId });
  let espera = configuracao.pollMs;
  while (!sinal.aborted) {
    aoBater();
    try {
      const resumo = await consumirEvidenciasUmaVez(porta, dependencias, {
        workerId,
        limite: configuracao.lote,
        leaseSegundos: configuracao.leaseSegundos,
        deveParar: () => { aoBater(); return sinal.aborted; },
      });
      const trabalhou = resumo.reivindicadas > 0 || resumo.objetosRemovidos > 0;
      espera = trabalhou ? configuracao.pollMs : Math.min(espera * 2, configuracao.ociosoMaxMs);
      if (trabalhou) logger.info('sac.evidencia.passada', { subsystem: 'queue', workerId, ...resumo });
    } catch (error: unknown) {
      espera = configuracao.ociosoMaxMs;
      logger.error('sac.evidencia.passada_falhou', { subsystem: 'queue', workerId, erro: sanitizeErrorForLog(error) });
    }
    await esperar(espera, sinal);
  }
  logger.info('sac.evidencia.worker_parado', { subsystem: 'queue', workerId });
}
