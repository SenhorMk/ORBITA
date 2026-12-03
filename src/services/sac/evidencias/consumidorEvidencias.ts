import { logger } from '../../../lib/observability/logger';

/** Só nome e código: a mensagem de um erro de rede pode carregar a URL assinada da foto. */
function erroSemConteudo(erro: unknown): { readonly name: string; readonly code?: string } {
  if (!(erro instanceof Error)) return { name: 'Desconhecido' };
  const code = (erro as NodeJS.ErrnoException).code;
  return typeof code === 'string' ? { name: erro.name, code } : { name: erro.name };
}

import type { Antivirus } from './antivirusClamav';
import type { ResultadoDoDownload } from './baixadorSeguro';
import type { conferirImagem } from './imagemDaEvidencia';
import { esperaDaTentativa, processarEvidencia, type DesfechoDaEvidencia } from './processarEvidencia';

/**
 * Um passo do worker de evidências (MSG-016): reivindica fotos em quarentena,
 * processa cada uma e grava o desfecho com fencing; depois drena a fila de
 * remoção de objetos. Os logs levam ids e desfecho, nunca URL, bytes ou hash.
 */
export interface EvidenciaReivindicada {
  readonly evidenciaId: string;
  readonly organizacaoId: string;
  readonly conexaoId: string | null;
  readonly origemUrl: string;
  readonly tentativas: number;
  readonly fencingToken: number;
}

export interface PosseDaEvidencia {
  readonly evidenciaId: string;
  readonly workerId: string;
  readonly fencingToken: number;
}

export type OrigensDaConexao =
  | { readonly _tag: 'Origens'; readonly origens: ReadonlySet<string> }
  | { readonly _tag: 'Removida' }
  | { readonly _tag: 'Indisponivel' };

export interface RemocaoReivindicada {
  readonly remocaoId: number;
  readonly caminho: string;
}

export interface PortaDoConsumidorEvidencias {
  reivindicar(opcoes: { readonly workerId: string; readonly limite: number; readonly leaseSegundos: number }): Promise<readonly EvidenciaReivindicada[]>;
  origensDaConexao(organizacaoId: string, conexaoId: string): Promise<OrigensDaConexao>;
  guardar(caminho: string, copia: Buffer): Promise<boolean>;
  concluir(posse: PosseDaEvidencia, desfecho: DesfechoDaEvidencia): Promise<string>;
  reivindicarRemocoes(opcoes: { readonly workerId: string; readonly limite: number; readonly leaseSegundos: number }): Promise<readonly RemocaoReivindicada[]>;
  removerObjeto(caminho: string): Promise<boolean>;
  concluirRemocao(remocaoId: number, workerId: string, removido: boolean): Promise<string>;
}

export interface DependenciasDoConsumidor {
  readonly antivirus: Antivirus;
  readonly conferir: typeof conferirImagem;
  readonly baixar: (url: string, origens: ReadonlySet<string>) => Promise<ResultadoDoDownload>;
}

export interface OpcoesDoPasso {
  readonly workerId: string;
  readonly limite: number;
  readonly leaseSegundos: number;
  readonly deveParar: () => boolean;
}

export interface ResumoDoPasso {
  readonly reivindicadas: number;
  readonly limpas: number;
  readonly rejeitadas: number;
  readonly falhas: number;
  readonly possePerdida: number;
  readonly objetosRemovidos: number;
}

async function desfechoDe(
  porta: PortaDoConsumidorEvidencias,
  deps: DependenciasDoConsumidor,
  evidencia: EvidenciaReivindicada,
): Promise<DesfechoDaEvidencia> {
  if (evidencia.conexaoId === null) return { _tag: 'Rejeitada', motivo: 'conexao_indisponivel', sha256: null, bytes: null, mime: null };
  const origens = await porta.origensDaConexao(evidencia.organizacaoId, evidencia.conexaoId);
  if (origens._tag === 'Removida') return { _tag: 'Rejeitada', motivo: 'conexao_indisponivel', sha256: null, bytes: null, mime: null };
  if (origens._tag === 'Indisponivel') return { _tag: 'Falha', etapa: 'download', repetirEmSegundos: esperaDaTentativa(evidencia.tentativas) };
  return processarEvidencia(evidencia, {
    baixar: (url) => deps.baixar(url, origens.origens),
    antivirus: deps.antivirus,
    conferir: deps.conferir,
    guardar: (caminho, copia) => porta.guardar(caminho, copia),
  });
}

export async function consumirEvidenciasUmaVez(
  porta: PortaDoConsumidorEvidencias,
  deps: DependenciasDoConsumidor,
  opcoes: OpcoesDoPasso,
): Promise<ResumoDoPasso> {
  const contagem = { limpas: 0, rejeitadas: 0, falhas: 0, possePerdida: 0, objetosRemovidos: 0 };
  const reivindicadas = await porta.reivindicar(opcoes);

  for (const evidencia of reivindicadas) {
    if (opcoes.deveParar()) break;
    const contexto = { subsystem: 'queue' as const, organizacaoId: evidencia.organizacaoId, recurso: evidencia.evidenciaId };
    let desfecho: DesfechoDaEvidencia;
    try {
      desfecho = await desfechoDe(porta, deps, evidencia);
    } catch (erro: unknown) {
      logger.error('sac.evidencia.processamento_falhou', { ...contexto, erro: erroSemConteudo(erro) });
      desfecho = { _tag: 'Falha', etapa: 'download', repetirEmSegundos: esperaDaTentativa(evidencia.tentativas) };
    }
    const status = await porta.concluir(
      { evidenciaId: evidencia.evidenciaId, workerId: opcoes.workerId, fencingToken: evidencia.fencingToken },
      desfecho,
    );
    if (status === 'limpa') contagem.limpas += 1;
    else if (status === 'rejeitada') contagem.rejeitadas += 1;
    else if (status === 'pendente') contagem.falhas += 1;
    else contagem.possePerdida += 1;
    logger.info('sac.evidencia.concluida', {
      ...contexto,
      outcome: status,
      desfecho: desfecho._tag,
      motivo: desfecho._tag === 'Rejeitada' ? desfecho.motivo : desfecho._tag === 'Falha' ? desfecho.etapa : undefined,
      tentativa: evidencia.tentativas,
    });
  }

  if (!opcoes.deveParar()) {
    for (const remocao of await porta.reivindicarRemocoes({ ...opcoes, limite: 20 })) {
      const removido = await porta.removerObjeto(remocao.caminho);
      await porta.concluirRemocao(remocao.remocaoId, opcoes.workerId, removido);
      if (removido) contagem.objetosRemovidos += 1;
      else logger.warn('sac.evidencia.remocao_adiada', { subsystem: 'queue', recurso: String(remocao.remocaoId) });
    }
  }

  return { reivindicadas: reivindicadas.length, ...contagem };
}
