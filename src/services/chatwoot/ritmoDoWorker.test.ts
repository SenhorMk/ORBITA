import { describe, expect, it, vi } from 'vitest';

import {
  comVariacao, espacar, guardarPorTempo, PAUSA_OCIOSA_INICIAL_MS, PAUSA_OCIOSA_MAXIMA_MS, proximaPausaOciosa, renovacaoEspacada,
} from './ritmoDoWorker';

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

describe('comVariacao', () => {
  it('fica entre 80% e 120% da pausa', () => {
    expect(comVariacao(10_000, () => 0)).toBe(8_000);
    expect(comVariacao(10_000, () => 1)).toBe(12_000);
    expect(comVariacao(10_000, () => 0.5)).toBe(10_000);
  });
});

describe('espacar', () => {
  it('executa no máximo uma vez por intervalo e devolve o valor de adiado no meio', async () => {
    let agora = 0;
    const executar = vi.fn(async () => 3);
    const reaper = espacar(executar, 30_000, 0, () => agora);

    expect(await reaper()).toBe(3);
    agora = 29_999;
    expect(await reaper()).toBe(0);
    agora = 30_000;
    expect(await reaper()).toBe(3);
    expect(executar).toHaveBeenCalledTimes(2);
  });

  it('falha não conta como execução', async () => {
    const executar = vi.fn().mockRejectedValueOnce(new Error('banco fora')).mockResolvedValue(1);
    const reaper = espacar(executar, 30_000, 0, () => 0);

    await expect(reaper()).rejects.toThrow('banco fora');
    expect(await reaper()).toBe(1);
    expect(await reaper()).toBe(0);
  });
});

describe('renovacaoEspacada', () => {
  const ok = { data: true, error: null };
  function bancoFalso(resposta: { data: unknown; error: unknown } = ok) {
    return { rpc: vi.fn(async () => resposta) };
  }

  it('espaça a renovação pronta por inbox e deixa as outras RPCs passarem', async () => {
    let agora = 0;
    const banco = bancoFalso();
    const espacado = renovacaoEspacada(banco, 5_000, () => agora);
    const renovar = (inbox: number) => espacado.rpc('renovar_worker_ai_first_inbox', { p_inbox: inbox, p_pronto: true });

    await renovar(1);
    await renovar(2);
    agora = 4_999;
    expect(await renovar(1)).toEqual(ok);
    await espacado.rpc('reivindicar_geracao_ai_first', { p_org: 'x' });
    expect(banco.rpc).toHaveBeenCalledTimes(3);

    agora = 5_000;
    await renovar(1);
    expect(banco.rpc).toHaveBeenCalledTimes(4);
  });

  it('nunca adia a renovação como não pronta, e ela zera o espaçamento', async () => {
    const banco = bancoFalso();
    const espacado = renovacaoEspacada(banco, 5_000, () => 0);

    await espacado.rpc('renovar_worker_ai_first', { p_pronto: true });
    await espacado.rpc('renovar_worker_ai_first', { p_pronto: false });
    await espacado.rpc('renovar_worker_ai_first', { p_pronto: false });
    await espacado.rpc('renovar_worker_ai_first', { p_pronto: true });
    expect(banco.rpc).toHaveBeenCalledTimes(4);
  });

  it('resposta diferente de true ou erro não abre espaçamento', async () => {
    for (const resposta of [{ data: false, error: null }, { data: null, error: { message: 'x' } }]) {
      const banco = bancoFalso(resposta);
      const espacado = renovacaoEspacada(banco, 5_000, () => 0);
      await espacado.rpc('renovar_worker_ai_first', { p_pronto: true });
      expect(await espacado.rpc('renovar_worker_ai_first', { p_pronto: true })).toEqual(resposta);
      expect(banco.rpc).toHaveBeenCalledTimes(2);
    }
  });
});