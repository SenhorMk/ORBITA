import { beforeEach, describe, expect, it, vi } from 'vitest';

const escopo = { organizationId: '00000000-0000-4000-8000-000000000001', actorId: '00000000-0000-4000-8000-000000000009' };

const mocks = vi.hoisted(() => ({
  getAllEnriched: vi.fn(),
  getAll: vi.fn(),
  getArquivados: vi.fn(),
  clientes: vi.fn(),
  categorias: vi.fn(),
  versao: vi.fn(),
}));

vi.mock('@/lib/requestOrganizationContext', () => ({
  resolveVerifiedOrganizationScope: vi.fn(async () => ({ _tag: 'RequestScopeResolved', scope: escopo })),
}));
vi.mock('@/repositories/pedidoRepository', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/repositories/pedidoRepository')>();
  return { ...original, pedidoRepository: { getAllEnriched: mocks.getAllEnriched } };
});
vi.mock('@/repositories/produtoRepository', () => ({
  produtoRepository: { getAll: mocks.getAll, getArquivados: mocks.getArquivados },
}));
vi.mock('@/repositories/clienteRepository', () => ({ clienteRepository: { getAll: mocks.clientes } }));
vi.mock('@/services/armazenamentoDeImagemEscolhido', () => ({ armazenamentoDeImagem: {} }));
vi.mock('@/services/imagemEfetivaDoProduto', () => ({ comImagemEfetiva: async (_s: unknown, lista: unknown) => lista }));
vi.mock('@/lib/supabaseServer', () => ({
  supabaseServer: { from: () => ({ select: () => ({ eq: mocks.categorias }) }), rpc: mocks.versao },
}));

import { GET } from './route';

describe('GET /api/dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAll.mockResolvedValue([]);
    mocks.getArquivados.mockResolvedValue([]);
    mocks.clientes.mockResolvedValue([]);
    mocks.categorias.mockResolvedValue({ data: [], error: null });
    mocks.versao.mockResolvedValue({ data: 7, error: null });
  });

  it('lê os pedidos uma vez só e tira as estatísticas da mesma lista', async () => {
    const hoje = new Date().toISOString();
    mocks.getAllEnriched.mockResolvedValue([
      { status: 'Atendido', total: '100.00', data: hoje },
      { status: 'Cancelado', total: '50.00', data: hoje },
    ]);

    const resposta = await GET(new Request('http://localhost/api/dashboard'));
    const corpo = await resposta.json();

    expect(mocks.getAllEnriched).toHaveBeenCalledTimes(1);
    expect(corpo.data.pedidos).toHaveLength(2);
    expect(corpo.data.estatisticas).toMatchObject({ totalPedidos: 2, cancelados: 1, atendidos: 1, faturamento30Dias: 100 });
  });

  it('qualquer leitura que falha derruba a resposta, sem zeros silenciosos', async () => {
    mocks.getAllEnriched.mockResolvedValue([]);
    mocks.categorias.mockResolvedValue({ data: null, error: new Error('categorias fora') });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const resposta = await GET(new Request('http://localhost/api/dashboard'));

    expect(resposta.status).toBe(500);
  });

  it('com a mesma versão responde 304 sem reler as tabelas', async () => {
    mocks.getAllEnriched.mockResolvedValue([]);
    const primeira = await GET(new Request('http://localhost/api/dashboard'));
    const etag = primeira.headers.get('etag');
    expect(etag).toMatch(/^W\/"painel-[0-9a-f]{32}"$/u);
    expect(primeira.headers.get('cache-control')).toBe('private, no-cache');
    vi.clearAllMocks();
    mocks.versao.mockResolvedValue({ data: 7, error: null });

    const segunda = await GET(new Request('http://localhost/api/dashboard', { headers: { 'If-None-Match': etag! } }));

    expect(segunda.status).toBe(304);
    expect(mocks.getAllEnriched).not.toHaveBeenCalled();
    expect(mocks.getAll).not.toHaveBeenCalled();
  });

  it('versão nova devolve os dados de novo', async () => {
    mocks.getAllEnriched.mockResolvedValue([]);
    const etag = (await GET(new Request('http://localhost/api/dashboard'))).headers.get('etag')!;
    mocks.versao.mockResolvedValue({ data: 8, error: null });

    const resposta = await GET(new Request('http://localhost/api/dashboard', { headers: { 'If-None-Match': etag } }));

    expect(resposta.status).toBe(200);
    expect(resposta.headers.get('etag')).not.toBe(etag);
  });

  it('sem a RPC (migration não aplicada) segue como antes, sem ETag', async () => {
    mocks.getAllEnriched.mockResolvedValue([]);
    mocks.versao.mockResolvedValue({ data: null, error: { message: 'function not found' } });

    const resposta = await GET(new Request('http://localhost/api/dashboard', { headers: { 'If-None-Match': '*' } }));

    expect(resposta.status).toBe(200);
    expect(resposta.headers.get('etag')).toBeNull();
  });
});