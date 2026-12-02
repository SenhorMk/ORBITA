import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import type { BlingPort } from '@/services/blingPort';
import { acoesDoPainelDoAssistente, type RotasDoPainel } from './adaptadorDasAcoes';

const ORG = '0b3f9a3e-0000-4000-8000-000000000001';
const PEDIDO = '11111111-1111-4111-8111-000000000034';
type Linha = Record<string, unknown>;

/** Banco falso que registra as tabelas lidas e aplica os filtros de verdade. */
function banco(tabelas: Record<string, Linha[]>, lidas: string[]): SupabaseClient {
  const consulta = (linhas: Linha[]): unknown => {
    let atuais = [...linhas];
    const api = {
      select: () => api,
      eq: (c: string, v: unknown) => { atuais = atuais.filter(l => l[c] === v); return api; },
      in: (c: string, vs: unknown[]) => { atuais = atuais.filter(l => vs.includes(l[c])); return api; },
      limit: () => api,
      then: (ok: (r: { data: Linha[]; error: null }) => unknown) => Promise.resolve({ data: atuais, error: null }).then(ok),
    };
    return api;
  };
  return { from: (t: string) => { lidas.push(t); return consulta(tabelas[t] ?? []); } } as unknown as SupabaseClient;
}

describe('adaptador das ações do assistente', () => {
  it('NF-e existente vem da tabela canônica documentos_fiscais, só da organização ativa', async () => {
    const lidas: string[] = [];
    const db = banco({
      pedidos: [{ id: PEDIDO, numero: '34', bling_id: '7734', total: 150, data: '2026-12-01', organizacao_id: ORG }],
      documentos_fiscais: [
        { pedido_id: PEDIDO, numero: '1200', organizacao_id: ORG },
        { pedido_id: PEDIDO, numero: '9999', organizacao_id: 'outra' },
      ],
    }, lidas);
    const scope = { organizationId: ORG } as unknown as VerifiedOrganizationScope;
    const portas = acoesDoPainelDoAssistente(db, {} as BlingPort, scope, new Request('https://orbita.test/api'), {} as RotasDoPainel);
    expect(await portas.pedidosParaNfe(['34'])).toEqual([
      { id: PEDIDO, numero: '34', blingId: '7734', total: 150, data: '2026-12-01', nfeNumero: '1200' },
    ]);
    expect(lidas).toEqual(['pedidos', 'documentos_fiscais']);
  });
});
