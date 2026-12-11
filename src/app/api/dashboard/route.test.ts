import { beforeEach, describe, expect, it, vi } from 'vitest';

const escopo = { organizationId: '00000000-0000-4000-8000-000000000001' };

const mocks = vi.hoisted(() => ({
  getAllEnriched: vi.fn(),
  getAll: vi.fn(),
  getArquivados: vi.fn(),
  clientes: vi.fn(),
  categorias: vi.fn(),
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
  supabaseServer: { from: () => ({ select: () => ({ eq: mocks.categorias }) }) },
}));

import { GET } from './route';

describe('GET /api/dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAll.mockResolvedValue([]);
    mocks.getArquivados.mockResolvedValue([]);
    mocks.clientes.mockResolvedValue([]);
    mocks.categorias.mockResolvedValue({ data: [], error: null });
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
});
