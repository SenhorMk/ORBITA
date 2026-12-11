import { describe, expect, it, vi } from 'vitest';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import { respostaDaConsignacao } from '@/app/api/consignacoes/resposta';
import { criarRemessa, type PortasDaConsignacao } from './consignacao';

const id = '11111111-1111-4111-8111-111111111111';
const segundo = '22222222-2222-4222-8222-222222222222';
const scope = { organizationId: id, actorId: id } as VerifiedOrganizationScope;

describe('consignação falha fechada', () => {
  it('recusa do primeiro lançamento dá erro HTTP e interrompe os demais envios', async () => {
    const lancar = vi.fn<PortasDaConsignacao['lancar']>(async () => ({ _tag: 'RemotoRecusou', status: 403 }));
    const portas: PortasDaConsignacao = {
      async rpc(_scope, operacao) {
        if (operacao === 'criar') return { _tag: 'ok', valor: { id, numero: 1, itens: [
          { itemId: id, blingId: '901', quantidade: 1 }, { itemId: segundo, blingId: '902', quantidade: 1 },
        ] } };
        if (operacao === 'reivindicar_bling') return { _tag: 'ok', valor: {
          tentativa: id, blingId: '901', quantidade: 1, depositoId: 5, operacao: 'S',
        } };
        if (operacao === 'verificar_bling') return { _tag: 'ok', valor: { pendencias: 2, indeterminados: 0 } };
        return { _tag: 'ok', valor: null };
      },
      deposito: async () => ({ id: 5 }), pendentes: async () => null, lancar,
    };
    const resultado = await criarRemessa(portas, scope, { chave: id, clienteId: id, itens: [{ produtoId: id, quantidade: 1, precoUnitario: 10 }] });
    const resposta = respostaDaConsignacao(resultado);
    expect(resposta.status).toBe(409);
    expect(await resposta.json()).toMatchObject({ success: false, data: { id, integracaoBloqueada: true } });
    expect(lancar).toHaveBeenCalledTimes(1);
  });
});
