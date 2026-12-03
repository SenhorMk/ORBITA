import crypto from 'node:crypto';

import sharp, { type Metadata } from 'sharp';

/**
 * Regras de imagem da evidência (MSG-016): JPEG, PNG ou WebP, até 5 MiB, até
 * 8192 px de lado e 40 megapixels. O formato vale pelos bytes, nunca pelo nome,
 * pela extensão ou pelo tipo declarado. A cópia guardada é sempre uma imagem
 * nova, decodificada e recodificada em WebP: metadados (EXIF com localização,
 * perfis, comentários) e qualquer dado anexado depois da imagem não passam.
 */
export const TAMANHO_MAXIMO_DA_EVIDENCIA = 5 * 1024 * 1024;
const LADO_MAXIMO = 8192;
const PIXELS_MAXIMOS = 40_000_000;
const LADO_DA_COPIA = 2048;

export type FormatoDeImagem = 'image/jpeg' | 'image/png' | 'image/webp';

/** O formato pelos primeiros bytes. Qualquer outra coisa é `null`. */
export function formatoPelosBytes(bytes: Uint8Array): FormatoDeImagem | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return 'image/png';
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

const FORMATO_DO_SHARP: Readonly<Record<string, FormatoDeImagem>> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export type ImagemConferida =
  | {
      readonly _tag: 'Valida';
      readonly formato: FormatoDeImagem;
      readonly sha256: string;
      readonly bytes: number;
      readonly copia: Buffer;
      readonly largura: number;
      readonly altura: number;
    }
  | { readonly _tag: 'Invalida'; readonly motivo: 'grande_demais' | 'formato_invalido' | 'dimensoes_invalidas'; readonly sha256: string | null };

export function sha256(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/**
 * Confere os bytes e produz a cópia sem metadados. Os bytes já passaram no
 * antivírus; aqui se prova que são uma imagem inteira do formato que dizem ser.
 * O decodificador recusa acima do limite de pixels antes de alocar a imagem
 * (bomba de descompressão), e a orientação do EXIF é aplicada antes de ele ser
 * descartado.
 */
export async function conferirImagem(bytes: Buffer): Promise<ImagemConferida> {
  const hash = sha256(bytes);
  if (bytes.length === 0 || bytes.length > TAMANHO_MAXIMO_DA_EVIDENCIA) return { _tag: 'Invalida', motivo: 'grande_demais', sha256: hash };
  const formato = formatoPelosBytes(bytes);
  if (formato === null) return { _tag: 'Invalida', motivo: 'formato_invalido', sha256: hash };

  const opcoes = { limitInputPixels: PIXELS_MAXIMOS, failOn: 'error', sequentialRead: true, animated: false } as const;
  let metadados: Metadata;
  try {
    // Só o cabeçalho, sem decodificar: o limite de pixels vale na decodificação
    // abaixo, e aqui a recusa sai com o motivo certo.
    metadados = await sharp(bytes, { ...opcoes, limitInputPixels: false }).metadata();
  } catch {
    return { _tag: 'Invalida', motivo: 'formato_invalido', sha256: hash };
  }
  if (metadados.format === undefined || FORMATO_DO_SHARP[metadados.format] !== formato) {
    return { _tag: 'Invalida', motivo: 'formato_invalido', sha256: hash };
  }
  const { width, height } = metadados;
  if (!width || !height || width > LADO_MAXIMO || height > LADO_MAXIMO || width * height > PIXELS_MAXIMOS) {
    return { _tag: 'Invalida', motivo: 'dimensoes_invalidas', sha256: hash };
  }

  try {
    const { data, info } = await sharp(bytes, opcoes)
      .rotate()
      .resize({ width: LADO_DA_COPIA, height: LADO_DA_COPIA, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { _tag: 'Valida', formato, sha256: hash, bytes: bytes.length, copia: data, largura: info.width, altura: info.height };
  } catch {
    // Cabeçalho válido com corpo truncado ou corrompido só aparece ao decodificar tudo.
    return { _tag: 'Invalida', motivo: 'formato_invalido', sha256: hash };
  }
}
