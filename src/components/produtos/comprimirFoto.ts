import { tipoDeImagemPermitido, type TipoDeImagem } from '@/lib/config/produtoImagemContract';

/**
 * Lado maior da foto guardada. A maior exibição hoje é o detalhe do produto;
 * 1.280 px cobre tela retina com folga e é o teto que o plano de otimização
 * propõe para a variante de detalhe.
 */
export const LADO_MAXIMO_DA_FOTO_PX = 1_280;
export const QUALIDADE_DA_FOTO = 0.85;

/**
 * As medidas finais: reduz proporcionalmente até o lado maior caber em
 * `ladoMaximo`, nunca amplia.
 */
export function medidasReduzidas(largura: number, altura: number, ladoMaximo = LADO_MAXIMO_DA_FOTO_PX) {
  const maior = Math.max(largura, altura);
  if (maior <= ladoMaximo) return { largura, altura };
  const escala = ladoMaximo / maior;
  return { largura: Math.max(1, Math.round(largura * escala)), altura: Math.max(1, Math.round(altura * escala)) };
}

/**
 * O formato de saída. JPEG e WebP continuam como vieram. PNG sem transparência
 * vira JPEG, que para foto é muitas vezes menor; PNG com transparência continua
 * PNG, para o fundo não mudar. WebP não é imposto a todos porque a foto também
 * é importada pelo Bling, que tem JPEG e PNG como formatos seguros.
 */
export function formatoDeSaida(tipo: TipoDeImagem, temTransparencia: boolean): TipoDeImagem {
  if (tipo === 'image/png' && !temTransparencia) return 'image/jpeg';
  return tipo;
}

const EXTENSAO: Readonly<Record<TipoDeImagem, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Algum pixel não totalmente opaco? Lê só o canal alfa. */
export function temPixelTransparente(dados: Uint8ClampedArray): boolean {
  for (let i = 3; i < dados.length; i += 4) if (dados[i]! < 255) return true;
  return false;
}

/**
 * Reduz e recomprime a foto no navegador antes do envio, para o Storage guardar
 * e servir arquivos de dezenas ou centenas de KB, não de MB. As fotos que
 * existiam tinham em média 1,47 MB.
 *
 * Nunca piora: se o resultado não for menor que o original, ou se o navegador
 * não conseguir decodificar a imagem, envia o original como antes (o servidor e
 * o bucket continuam conferindo tipo e tamanho). Metadados como EXIF não passam
 * pelo canvas, e `createImageBitmap` já aplica a orientação da câmera.
 */
export async function comprimirFoto(original: File): Promise<File> {
  if (!tipoDeImagemPermitido(original.type) || typeof createImageBitmap !== 'function') return original;
  try {
    const bitmap = await createImageBitmap(original, { imageOrientation: 'from-image' });
    const { largura, altura } = medidasReduzidas(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = largura;
    canvas.height = altura;
    const contexto = canvas.getContext('2d');
    if (!contexto) return original;
    contexto.drawImage(bitmap, 0, 0, largura, altura);
    bitmap.close();

    const transparente = original.type === 'image/png'
      && temPixelTransparente(contexto.getImageData(0, 0, largura, altura).data);
    const tipo = formatoDeSaida(original.type, transparente);
    const blob = await new Promise<Blob | null>((resolver) => canvas.toBlob(resolver, tipo, QUALIDADE_DA_FOTO));
    if (!blob || blob.type !== tipo || blob.size >= original.size) return original;

    const base = original.name.replace(/\.[^.]+$/u, '') || 'foto';
    return new File([blob], `${base}.${EXTENSAO[tipo]}`, { type: tipo, lastModified: original.lastModified });
  } catch {
    return original;
  }
}
