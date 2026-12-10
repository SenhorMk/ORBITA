import { describe, expect, it, vi } from 'vitest';

import { guardarPorTempo, PAUSA_OCIOSA_INICIAL_MS, PAUSA_OCIOSA_MAXIMA_MS, proximaPausaOciosa } from './ritmoDoWorker';

describe('pausa ociosa do worker', () => {
  it('começa em 2 s, dobra a cada passada vazia e para no teto', () => {
    const pausas: number[] = [];
    let atual: number | null = null;
    for (let i = 0; i < 6; i++) { atual = proximaPausaOciosa(atual); pausas.push(atual); }
    expect(pausas).toEqual([2_000, 4_000, 8_000, 10_000, 10_000, 10_000]);
  });

  it('o teto fica abaixo dos 30 s de pronto_ate do runtime', () => {
    expect(PAUSA_OCIOSA_MAXIMA_MS).toBeLessThan(30_000);
    expect(proximaPausaOciosa(null)).toBe(PAUSA_OCIOSA_INICIAL_MS);
  });
});

describe('guardarPorTempo', () => {
  it('reaproveita o resultado dentro da validade e lê de novo depois', async () => {
    let agora = 0;
    const ler = vi.fn(async () => ({ id: agora }));
    const obter = guardarPorTempo(ler, 60_000, () => agora);

    await obter();
    agora = 59_999;
    await obter();
    expect(ler).toHaveBeenCalledTimes(1);

    agora = 60_000;
    await obter();
    expect(ler).toHaveBeenCalledTimes(2);
  });

  it('não guarda nulo nem erro', async () => {
    const ler = vi.fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('banco fora'))
      .mockResolvedValue('adapter');
    const obter = guardarPorTempo(ler, 60_000, () => 0);

    expect(await obter()).toBeNull();
    await expect(obter()).rejects.toThrow('banco fora');
    expect(await obter()).toBe('adapter');
    expect(await obter()).toBe('adapter');
    expect(ler).toHaveBeenCalledTimes(3);
  });

  it('chamadas simultâneas fazem uma leitura só', async () => {
    let soltar: (v: string) => void = () => {};
    const ler = vi.fn(() => new Promise<string>((r) => { soltar = r; }));
    const obter = guardarPorTempo(ler, 60_000, () => 0);

    const a = obter();
    const b = obter();
    soltar('adapter');
    expect(await Promise.all([a, b])).toEqual(['adapter', 'adapter']);
    expect(ler).toHaveBeenCalledTimes(1);
  });
});
