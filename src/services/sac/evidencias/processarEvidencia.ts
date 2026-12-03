import type { Antivirus } from './antivirusClamav';
import type { ResultadoDoDownload } from './baixadorSeguro';
import { formatoPelosBytes, sha256, TAMANHO_MAXIMO_DA_EVIDENCIA, type conferirImagem, type FormatoDeImagem } from './imagemDaEvidencia';

/**
 * O caminho de uma foto, da quarentena ao desfecho (MSG-016). A ordem importa:
 *
 * 1. baixar dentro da política (origem da conexão, sem rede interna, até 5 MiB);
 * 2. conferir os primeiros bytes (barato, sem decodificar nada);
 * 3. antivírus, antes de qualquer decodificador tocar o conteúdo;
 * 4. decodificar inteira e produzir a cópia sem metadados;
 * 5. gravar a cópia num caminho que é função só da evidência, de modo que
 *    repetir depois de uma queda sobrescreve o mesmo objeto, sem duplicar.
 *
 * Erro de rede, scanner ou Storage fora do ar é `Falha` e volta à fila; nada
 * aqui transforma indisponibilidade em foto limpa.
 */
export type MotivoDeRejeicao =
  | 'grande_demais' | 'formato_invalido' | 'dimensoes_invalidas' | 'malicioso' | 'origem_recusada' | 'url_expirada' | 'conexao_indisponivel';

export type DesfechoDaEvidencia =
  | {
      readonly _tag: 'Limpa';
      readonly sha256: string;
      readonly bytes: number;
      readonly mime: FormatoDeImagem;
      readonly largura: number;
      readonly altura: number;
      readonly caminho: string;
    }
  | {
      readonly _tag: 'Rejeitada';
      readonly motivo: MotivoDeRejeicao;
      readonly sha256: string | null;
      readonly bytes: number | null;
      readonly mime: FormatoDeImagem | null;
    }
  | { readonly _tag: 'Falha'; readonly etapa: 'download' | 'antivirus' | 'armazenamento'; readonly repetirEmSegundos: number };

export interface EvidenciaEmProcesso {
  readonly evidenciaId: string;
  readonly organizacaoId: string;
  readonly origemUrl: string;
  readonly tentativas: number;
}

export interface DependenciasDoProcesso {
  readonly baixar: (url: string) => Promise<ResultadoDoDownload>;
  readonly antivirus: Antivirus;
  readonly conferir: typeof conferirImagem;
  readonly guardar: (caminho: string, copia: Buffer) => Promise<boolean>;
}

/** O objeto da cópia é função só da evidência; a migration confere o mesmo formato. */
export function caminhoDaCopia(organizacaoId: string, evidenciaId: string): string {
  return `${organizacaoId}/${evidenciaId}.webp`;
}

/** Espera crescente por tentativa: 1, 2, 4, 8 minutos, até 1 hora. */
export function esperaDaTentativa(tentativas: number): number {
  return Math.min(3600, 60 * 2 ** Math.max(0, tentativas - 1));
}

const rejeitar = (motivo: MotivoDeRejeicao, bytes: Buffer | null = null): DesfechoDaEvidencia => ({
  _tag: 'Rejeitada',
  motivo,
  sha256: bytes === null ? null : sha256(bytes),
  bytes: bytes === null || bytes.length === 0 ? null : bytes.length,
  mime: bytes === null ? null : formatoPelosBytes(bytes),
});

export async function processarEvidencia(evidencia: EvidenciaEmProcesso, deps: DependenciasDoProcesso): Promise<DesfechoDaEvidencia> {
  const espera = esperaDaTentativa(evidencia.tentativas);
  const download = await deps.baixar(evidencia.origemUrl);
  switch (download._tag) {
    case 'OrigemRecusada': return rejeitar('origem_recusada');
    case 'Expirada': return rejeitar('url_expirada');
    case 'GrandeDemais': return rejeitar('grande_demais');
    case 'Transitoria': return { _tag: 'Falha', etapa: 'download', repetirEmSegundos: espera };
    case 'Baixado': break;
  }
  const { bytes } = download;
  if (bytes.length === 0 || bytes.length > TAMANHO_MAXIMO_DA_EVIDENCIA) return rejeitar('grande_demais', bytes);
  if (formatoPelosBytes(bytes) === null) return rejeitar('formato_invalido', bytes);

  const veredito = await deps.antivirus.examinar(bytes);
  if (veredito._tag === 'Infectado') return rejeitar('malicioso', bytes);
  if (veredito._tag === 'Indisponivel') return { _tag: 'Falha', etapa: 'antivirus', repetirEmSegundos: espera };

  const imagem = await deps.conferir(bytes);
  if (imagem._tag === 'Invalida') return rejeitar(imagem.motivo, bytes);

  const caminho = caminhoDaCopia(evidencia.organizacaoId, evidencia.evidenciaId);
  if (!(await deps.guardar(caminho, imagem.copia))) return { _tag: 'Falha', etapa: 'armazenamento', repetirEmSegundos: espera };
  return {
    _tag: 'Limpa', sha256: imagem.sha256, bytes: imagem.bytes, mime: imagem.formato, largura: imagem.largura, altura: imagem.altura, caminho,
  };
}
