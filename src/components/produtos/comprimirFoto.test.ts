import { describe, expect, it } from 'vitest';

import { comprimirFoto, formatoDeSaida, medidasReduzidas, temPixelTransparente } from './comprimirFoto';

describe('medidas da foto comprimida', () => {
  it('reduz pelo lado maior mantendo a proporção', () => {
    expect(medidasReduzidas(4000, 3000)).toEqual({ largura: 1280, altura: 960 });
    expect(medidasReduzidas(1000, 4000)).toEqual({ largura: 320, altura: 1280 });
  });

  it('nunca amplia', () => {
    expect(medidasReduzidas(800, 600)).toEqual({ largura: 800, altura: 600 });
  });
});

describe('formato de saída', () => {
  it('PNG opaco vira JPEG; PNG transparente continua PNG', () => {
    expect(formatoDeSaida('image/png', false)).toBe('image/jpeg');
    expect(formatoDeSaida('image/png', true)).toBe('image/png');
  });

  it('JPEG e WebP continuam como vieram', () => {
    expect(formatoDeSaida('image/jpeg', false)).toBe('image/jpeg');
    expect(formatoDeSaida('image/webp', true)).toBe('image/webp');
  });

  it('detecta pixel com alfa abaixo de 255', () => {
    expect(temPixelTransparente(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]))).toBe(false);
    expect(temPixelTransparente(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 0]))).toBe(true);
  });
});

describe('comprimirFoto', () => {
  it('sem suporte do navegador, devolve o original', async () => {
    const original = new File([new Uint8Array(10)], 'a.png', { type: 'image/png' });
    expect(await comprimirFoto(original)).toBe(original);
  });

  it('tipo fora do contrato passa como veio, para o servidor recusar', async () => {
    const gif = new File([new Uint8Array(10)], 'a.gif', { type: 'image/gif' });
    expect(await comprimirFoto(gif)).toBe(gif);
  });
});
