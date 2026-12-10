import { describe, expect, it } from 'vitest';

import { copiarUm, tipoDoCaminho } from './copiar-fotos-entre-armazenamentos.mjs';

function memoria(inicial: Record<string, Buffer> = {}, { corromper = false } = {}) {
  const objetos = new Map(Object.entries(inicial));
  return {
    objetos,
    ler: async (c: string) => objetos.get(c) ?? null,
    tamanho: async (c: string) => objetos.get(c)?.length ?? null,
    gravar: async (c: string, bytes: Buffer) => {
      objetos.set(c, corromper ? Buffer.from('outra coisa') : bytes);
      return true;
    },
  };
}

const FOTO = 'org/prod/a.jpg';
const BYTES = Buffer.from('bytes-da-foto');

describe('copiarUm', () => {
  it('simulação não grava nada', async () => {
    const destino = memoria();
    expect(await copiarUm(FOTO, memoria({ [FOTO]: BYTES }), destino, false)).toBe('copiaria');
    expect(destino.objetos.size).toBe(0);
  });

  it('copia e confere o SHA-256 relendo o destino', async () => {
    const destino = memoria();
    expect(await copiarUm(FOTO, memoria({ [FOTO]: BYTES }), destino, true)).toBe('copiado');
    expect(destino.objetos.get(FOTO)).toEqual(BYTES);
  });

  it('pula o que já está no destino com o mesmo tamanho (idempotente)', async () => {
    expect(await copiarUm(FOTO, memoria({ [FOTO]: BYTES }), memoria({ [FOTO]: BYTES }), true)).toBe('ja_existe');
  });

  it('aponta divergência quando o destino não devolve os mesmos bytes', async () => {
    expect(await copiarUm(FOTO, memoria({ [FOTO]: BYTES }), memoria({}, { corromper: true }), true)).toBe('divergente');
  });

  it('ignora o que não é imagem e falha quando a origem não lê', async () => {
    expect(await copiarUm('org/prod/x.txt', memoria(), memoria(), true)).toBe('ignorado');
    expect(await copiarUm(FOTO, memoria(), memoria(), true)).toBe('falhou');
    expect(tipoDoCaminho('a/b/c.PNG')).toBe('image/png');
  });
});
