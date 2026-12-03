import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { conferirImagem, formatoPelosBytes, TAMANHO_MAXIMO_DA_EVIDENCIA } from './imagemDaEvidencia';

const cor = { r: 200, g: 40, b: 40 };
const imagem = (largura: number, altura: number) => sharp({ create: { width: largura, height: altura, channels: 3, background: cor } });

describe('formatoPelosBytes', () => {
  it('reconhece JPEG, PNG e WebP pelos bytes; GIF, ZIP, PDF e texto não', async () => {
    expect(formatoPelosBytes(await imagem(4, 4).jpeg().toBuffer())).toBe('image/jpeg');
    expect(formatoPelosBytes(await imagem(4, 4).png().toBuffer())).toBe('image/png');
    expect(formatoPelosBytes(await imagem(4, 4).webp().toBuffer())).toBe('image/webp');
    expect(formatoPelosBytes(await imagem(4, 4).gif().toBuffer())).toBeNull();
    expect(formatoPelosBytes(Buffer.from('PK\u0003\u0004conteudo'))).toBeNull();
    expect(formatoPelosBytes(Buffer.from('%PDF-1.7'))).toBeNull();
    expect(formatoPelosBytes(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
  });
});

describe('conferirImagem', () => {
  it('JPEG com EXIF de localização: a cópia é WebP nova, sem metadado nenhum', async () => {
    const original = await imagem(64, 48)
      .jpeg()
      .withMetadata({ exif: { IFD0: { Copyright: 'teste' }, IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '27/1 35/1 0/1' } } })
      .toBuffer();
    expect((await sharp(original).metadata()).exif).toBeDefined();

    const conferida = await conferirImagem(original);
    expect(conferida._tag).toBe('Valida');
    if (conferida._tag !== 'Valida') return;
    const copia = await sharp(conferida.copia).metadata();
    expect(copia.format).toBe('webp');
    expect(copia.exif).toBeUndefined();
    expect(copia.icc).toBeUndefined();
    expect(copia.xmp).toBeUndefined();
    expect(conferida.copia.includes(Buffer.from('teste'))).toBe(false);
    expect(conferida).toMatchObject({ formato: 'image/jpeg', largura: 64, altura: 48, bytes: original.length });
    expect(conferida.sha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('PNG e WebP válidos passam; foto grande é reduzida a 2048 px no maior lado', async () => {
    expect((await conferirImagem(await imagem(10, 10).png().toBuffer()))._tag).toBe('Valida');
    expect((await conferirImagem(await imagem(10, 10).webp().toBuffer()))._tag).toBe('Valida');
    const grande = await conferirImagem(await imagem(4000, 1000).jpeg().toBuffer());
    expect(grande).toMatchObject({ _tag: 'Valida', largura: 2048, altura: 512 });
  });

  it('MIME falso: GIF, ZIP ou texto com nome de foto não passam', async () => {
    for (const bytes of [await imagem(4, 4).gif().toBuffer(), Buffer.from('PK\u0003\u0004xx'), Buffer.from('não sou imagem')]) {
      expect(await conferirImagem(bytes)).toMatchObject({ _tag: 'Invalida', motivo: 'formato_invalido' });
    }
  });

  it('assinatura JPEG com corpo de PNG: o formato real diverge e é recusado', async () => {
    const png = await imagem(8, 8).png().toBuffer();
    const disfarcado = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), png]);
    expect(await conferirImagem(disfarcado)).toMatchObject({ _tag: 'Invalida', motivo: 'formato_invalido' });
  });

  it('JPEG truncado ou corrompido: recusado ao decodificar', async () => {
    const inteiro = await imagem(256, 256).jpeg().toBuffer();
    expect(await conferirImagem(inteiro.subarray(0, Math.floor(inteiro.length / 2)))).toMatchObject({ _tag: 'Invalida', motivo: 'formato_invalido' });
  });

  it('bomba de descompressão: PNG pequeno em bytes e enorme em pixels é recusado antes de decodificar', async () => {
    const bomba = await imagem(10_000, 10_000).png({ compressionLevel: 9 }).toBuffer();
    expect(bomba.length).toBeLessThan(TAMANHO_MAXIMO_DA_EVIDENCIA);
    expect(await conferirImagem(bomba)).toMatchObject({ _tag: 'Invalida', motivo: 'dimensoes_invalidas' });
    const muitosPixels = await imagem(7000, 7000).png({ compressionLevel: 9 }).toBuffer();
    expect(await conferirImagem(muitosPixels)).toMatchObject({ _tag: 'Invalida', motivo: 'dimensoes_invalidas' });
  });

  it('acima de 5 MiB ou vazio: grande demais', async () => {
    expect(await conferirImagem(Buffer.alloc(TAMANHO_MAXIMO_DA_EVIDENCIA + 1, 0xff))).toMatchObject({ motivo: 'grande_demais' });
    expect(await conferirImagem(Buffer.alloc(0))).toMatchObject({ motivo: 'grande_demais' });
  });

  it('ZIP anexado depois do JPEG (poliglota): a cópia é recodificada e o ZIP não passa', async () => {
    const jpeg = await imagem(32, 32).jpeg().toBuffer();
    const zip = Buffer.from('PK\u0003\u0004segredo-do-zip');
    const conferida = await conferirImagem(Buffer.concat([jpeg, zip]));
    expect(conferida._tag).toBe('Valida');
    if (conferida._tag === 'Valida') expect(conferida.copia.includes(Buffer.from('segredo-do-zip'))).toBe(false);
  });
});
