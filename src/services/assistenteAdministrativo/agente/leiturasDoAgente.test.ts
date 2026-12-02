import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import type { BlingPort } from '@/services/blingPort';
import { leiturasDoAgente } from './leiturasDoAgente';

const ORG = '0b3f9a3e-0000-4000-8000-000000000001';
const OUTRA = '0b3f9a3e-0000-4000-8000-000000000002';
type Linha = Record<string, unknown>;
const tabelas: Record<string, Linha[]> = {
  clientes: [
    { id: 'c1', nome: 'Wagner Cookies', organizacao_id: ORG },
    { id: 'c2', nome: 'Rafael Shuru', organizacao_id: ORG },
    { id: 'c9', nome: 'Wagner de Outra Loja', organizacao_id: OUTRA },
  ],
  pedidos: [
    { numero: '34', status: 'Pendente', total: 150, data: '2026-12-01T10:00:00Z', cliente_id: 'c1', organizacao_id: ORG },
    { numero: '35', status: 'Pendente', total: 70, data: '2026-12-01T11:00:00Z', cliente_id: 'c2', organizacao_id: ORG },
    { numero: '99', status: 'Pendente', total: 10, data: '2026-12-01T12:00:00Z', cliente_id: 'c9', organizacao_id: OUTRA },
  ],
  produtos: [
    { id: 'p1', nome: 'Rapé 15ml Nome - Cravo', codigo: 'HX-RAP-15-CRAVO', estoque: 4, situacao: 'ativo', organizacao_id: ORG },
    { id: 'p2', nome: 'Rapé 15ml Nome - Cacau', codigo: 'HX-RAP-15-CACAU', estoque: 2, situacao: 'ativo', organizacao_id: ORG },
    { id: 'p3', nome: 'Kuripe de bambu', codigo: 'KUR-1', estoque: 9, situacao: 'ativo', organizacao_id: ORG },
  ],
};

/** Banco falso mínimo: só os filtros que o adaptador usa, sempre aplicados de verdade. */
function bancoFalso(): SupabaseClient {
  const consulta = (linhas: Linha[]): unknown => {
    let atuais = [...linhas];
    const api = {
      select: () => api,
      eq: (c: string, v: unknown) => { atuais = atuais.filter(l => l[c] === v); return api; },
      in: (c: string, vs: unknown[]) => { atuais = atuais.filter(l => vs.includes(l[c])); return api; },
      order: (c: string, o: { ascending: boolean }) => { atuais.sort((a, b) => String(a[c]).localeCompare(String(b[c])) * (o.ascending ? 1 : -1)); return api; },
      limit: (n: number) => { atuais = atuais.slice(0, n); return api; },
      then: (ok: (r: { data: Linha[]; error: null }) => unknown) => Promise.resolve({ data: atuais, error: null }).then(ok),
    };
    return api;
  };
  return { from: (t: string) => consulta(tabelas[t] ?? []) } as unknown as SupabaseClient;
}
const scope = { organizationId: ORG, actorId: 'ator', role: 'admin' } as unknown as VerifiedOrganizationScope;
const leituras = () => leiturasDoAgente(bancoFalso(), {} as BlingPort, scope);

describe('leituras do agente: o sistema ranqueia, a IA interpreta', () => {
  it('acha o pedido do "wagne" (erro de digitação) com pontuação, só da organização ativa', async () => {
    const r = await leituras().buscarPedidos({ numero: '', cliente: 'wagne', situacao: '' });
    expect(r.map(p => [p.numero, p.cliente])).toEqual([['34', 'Wagner Cookies']]);
    expect(r[0].pontuacaoCliente).toBeGreaterThan(0.34);
  });

  it('produtos vêm ranqueados com pontuação (o mais provável primeiro) e sem ruído', async () => {
    const r = await leituras().buscarProdutos('rape de cravo');
    expect(r[0]).toMatchObject({ nome: 'Rapé 15ml Nome - Cravo', sku: 'HX-RAP-15-CRAVO' });
    expect(r[0].pontuacao).toBeGreaterThan(r[1]?.pontuacao ?? 0);
    expect(r.map(p => p.nome)).not.toContain('Kuripe de bambu');
  });

  it('contatos devolvem só nome e pontuação', async () => {
    expect(await leituras().buscarContatos('rafael')).toEqual([{ nome: 'Rafael Shuru', pontuacao: expect.any(Number) }]);
  });

  it('situação desconhecida não devolve nada (em vez de ignorar o filtro)', async () => {
    expect(await leituras().buscarPedidos({ numero: '', cliente: '', situacao: 'xpto' })).toEqual([]);
  });
});
