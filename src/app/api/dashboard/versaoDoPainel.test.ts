import { describe, expect, it } from 'vitest';

import { BALDE_MS, casaComIfNoneMatch, etagDoPainel, lerVersaoDoPainel } from './versaoDoPainel';

const escopo = { organizationId: 'org-a', actorId: 'ator-1' };

describe('etagDoPainel', () => {
  it('muda com versão, organização, ator e a cada balde de 15 min', () => {
    const base = etagDoPainel(escopo, '3', 0);
    expect(etagDoPainel(escopo, '3', BALDE_MS - 1)).toBe(base);
    expect(etagDoPainel(escopo, '3', BALDE_MS)).not.toBe(base);
    expect(etagDoPainel(escopo, '4', 0)).not.toBe(base);
    expect(etagDoPainel({ ...escopo, organizationId: 'org-b' }, '3', 0)).not.toBe(base);
    expect(etagDoPainel({ ...escopo, actorId: 'ator-2' }, '3', 0)).not.toBe(base);
  });
});

describe('casaComIfNoneMatch', () => {
  const etag = 'W/"painel-abc"';
  it('aceita a ETag, a forma forte, listas e *', () => {
    expect(casaComIfNoneMatch(etag, etag)).toBe(true);
    expect(casaComIfNoneMatch('"painel-abc"', etag)).toBe(true);
    expect(casaComIfNoneMatch('"x", W/"painel-abc"', etag)).toBe(true);
    expect(casaComIfNoneMatch('*', etag)).toBe(true);
    expect(casaComIfNoneMatch('W/"painel-xyz"', etag)).toBe(false);
    expect(casaComIfNoneMatch(null, etag)).toBe(false);
  });
});

describe('lerVersaoDoPainel', () => {
  const banco = (resposta: { data: unknown; error: unknown } | Error) => ({
    rpc: async () => { if (resposta instanceof Error) throw resposta; return resposta; },
  });
  it('lê número ou texto numérico e cai para null em erro ou formato estranho', async () => {
    expect(await lerVersaoDoPainel(banco({ data: 5, error: null }), 'o')).toBe('5');
    expect(await lerVersaoDoPainel(banco({ data: '9007199254740993', error: null }), 'o')).toBe('9007199254740993');
    expect(await lerVersaoDoPainel(banco({ data: null, error: { message: 'x' } }), 'o')).toBeNull();
    expect(await lerVersaoDoPainel(banco({ data: -1, error: null }), 'o')).toBeNull();
    expect(await lerVersaoDoPainel(banco(new Error('rede')), 'o')).toBeNull();
  });
});
