import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = '6cb72dee-39ef-4fa7-8bc6-6307f9f97b0b';
const PRODUTO = 'a85334d9-5bf9-4290-844b-7710e915fd03';

const mocks = vi.hoisted(() => ({ contexto: vi.fn(), eventos: vi.fn(), consultas: [] as { tabela: string; filtros: [string, unknown][] }[] }));

vi.mock('@/lib/requestOrganizationContext', () => ({ resolveActiveRequestOrganizationContext: mocks.contexto }));
vi.mock('@/services/auditService', () => ({ listAuditEvents: mocks.eventos }));
vi.mock('@/lib/supabaseServer', () => ({
  supabaseServer: {
    auth: { admin: { getUserById: async () => ({ data: null, error: new Error('fora do teste') }) } },
    from(tabela: string) {
      const consulta = { tabela, filtros: [] as [string, unknown][] };
      mocks.consultas.push(consulta);
      const linhas = tabela === 'produtos' ? [{ id: PRODUTO, bling_id: '540', nome: 'Tepi de Bambu', codigo: 'HX-TEPI-01' }] : [];
      const cadeia = {
        select: () => cadeia,
        eq: (coluna: string, valor: unknown) => { consulta.filtros.push([coluna, valor]); return cadeia; },
        in: (coluna: string, valores: unknown) => { consulta.filtros.push([coluna, valores]); return Promise.resolve({ data: linhas, error: null }); },
      };
      return cadeia;
    },
  },
}));

import { GET } from './route';

describe('GET /api/auditoria: resumo com nomes da organização ativa', () => {
  beforeEach(() => {
    mocks.consultas.length = 0;
    mocks.contexto.mockResolvedValue({
      _tag: 'OrganizationContextResolved',
      context: { organizationId: ORG, userId: 'ator', role: 'owner', capabilities: new Set(['organization:access', 'organization:manage']) },
    });
    mocks.eventos.mockResolvedValue({ total: 1, events: [{
      id: 'e1', organizacaoId: ORG, actorId: null, acao: 'catalog.assistant_product_edit', recurso: 'produto', recursoId: PRODUTO,
      correlationId: 'k', ipAddress: null, userAgent: null, metadata: { etapa: 'resultado', estado: 'aplicado', campo: 'estoque' },
      createdAt: '2026-12-02T21:13:00Z',
    }] });
  });

  it('lê o nome do produto filtrando pela organização e devolve o resumo', async () => {
    const resposta = await GET(new Request('http://localhost/api/auditoria') as never);
    const corpo = await resposta.json();
    expect(corpo.atividades[0].resumo).toBe('Estoque de Tepi de Bambu (HX-TEPI-01): alteração aplicada no Bling.');
    const produtos = mocks.consultas.find(c => c.tabela === 'produtos');
    expect(produtos?.filtros).toEqual([['organizacao_id', ORG], ['id', [PRODUTO]]]);
    expect(mocks.consultas.every(c => c.filtros[0]?.[0] !== 'organizacao_id' || c.filtros[0][1] === ORG)).toBe(true);
  });
});
