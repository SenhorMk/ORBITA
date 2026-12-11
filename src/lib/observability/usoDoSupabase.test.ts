import { describe, expect, it, vi } from 'vitest';

import { criarMedidorDoSupabase, fetchMedidoDoSupabase, recursoDaUrl, type UsoDoSupabase } from './usoDoSupabase';

const BASE = 'https://exemplo.supabase.co';

describe('recursoDaUrl', () => {
  it('guarda só o nome da tabela, RPC ou serviço, sem query nem IDs', () => {
    expect(recursoDaUrl('GET', `${BASE}/rest/v1/pedidos?organizacao_id=eq.abc&select=*`)).toBe('GET rest:pedidos');
    expect(recursoDaUrl('POST', `${BASE}/rest/v1/rpc/reivindicar_geracao_ai_first`)).toBe('POST rpc:reivindicar_geracao_ai_first');
    expect(recursoDaUrl('GET', `${BASE}/storage/v1/object/sign/x/y.png`)).toBe('GET storage');
    expect(recursoDaUrl('GET', 'nao é url')).toBe('GET outro');
  });
});

describe('criarMedidorDoSupabase', () => {
  function cenario(respostas: Array<Response | Error>) {
    let agora = 0;
    const emitidos: UsoDoSupabase[] = [];
    const fetchBase = vi.fn(async () => {
      agora += 10;
      const r = respostas.shift();
      if (r instanceof Error) throw r;
      return r ?? new Response('[]');
    });
    const medidor = criarMedidorDoSupabase({ origem: 'teste', intervaloMs: 60_000, agora: () => agora,
      emitir: (uso) => emitidos.push(uso), fetchBase: fetchBase as unknown as typeof fetch });
    return { medidor, emitidos, avancar: (ms: number) => { agora += ms; } };
  }

  it('conta chamadas, erros, 429/5xx e bytes por recurso, e emite uma linha por janela', async () => {
    const { medidor, emitidos, avancar } = cenario([
      new Response('12345'), new Response('x', { status: 429 }), new Response('', { status: 503 }), new Error('rede'),
    ]);
    await medidor.fetch(`${BASE}/rest/v1/pedidos?select=*`);
    await medidor.fetch(`${BASE}/rest/v1/pedidos`);
    await medidor.fetch(`${BASE}/rest/v1/rpc/x`, { method: 'POST' });
    await expect(medidor.fetch(`${BASE}/rest/v1/rpc/x`, { method: 'POST' })).rejects.toThrow('rede');
    await new Promise((r) => setTimeout(r, 0));
    expect(emitidos).toHaveLength(0);

    avancar(60_000);
    await medidor.fetch(`${BASE}/rest/v1/clientes`);
    expect(emitidos).toHaveLength(1);
    const [uso] = emitidos;
    expect(uso.totalChamadas).toBe(4);
    expect(uso.recursos['GET rest:pedidos']).toMatchObject({ chamadas: 2, erros: 1, status429: 1, bytes: 6, msP50: 10 });
    expect(uso.recursos['POST rpc:x']).toMatchObject({ chamadas: 2, erros: 2, status5xx: 1 });
    expect(JSON.stringify(uso)).not.toContain('select=');
  });

  it('não emite nada sem chamadas', () => {
    const { medidor, emitidos } = cenario([]);
    medidor.despejar();
    expect(emitidos).toHaveLength(0);
  });

  it('a resposta chega intacta a quem chamou', async () => {
    const { medidor } = cenario([new Response('{"ok":true}')]);
    const r = await medidor.fetch(`${BASE}/rest/v1/pedidos`);
    expect(await r.json()).toEqual({ ok: true });
  });
});

describe('fetchMedidoDoSupabase', () => {
  it('pode ser desligado por ORBITA_MEDIR_SUPABASE=false', () => {
    expect(fetchMedidoDoSupabase('app', { ORBITA_MEDIR_SUPABASE: 'false' })).toBeUndefined();
    expect(typeof fetchMedidoDoSupabase('app', {})).toBe('function');
  });
});
