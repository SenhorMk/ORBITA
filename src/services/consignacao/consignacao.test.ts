import { describe, expect, it, vi } from 'vitest';

import type { EscritaRemota } from '@/lib/integrations/bling/operacaoRemotaContract';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';

import { criarRemessa, operarRemessa, type PortasDaConsignacao } from './consignacao';

const scope = { organizationId: 'org', actorId: 'ator', role: 'member' } as unknown as VerifiedOrganizationScope;
const REMESSA = '11111111-1111-4111-8111-111111111111';
const ITEM_A = '22222222-2222-4222-8222-222222222222';
const ITEM_B = '33333333-3333-4333-8333-333333333333';
const EVENTO = '44444444-4444-4444-8444-444444444444';

function portas(sobrescrever: Partial<PortasDaConsignacao> = {}) {
  const rpc = vi.fn<PortasDaConsignacao['rpc']>(async (_s, operacao, _id, dados) => {
    if (operacao === 'reivindicar_bling') {
      const item = dados as { itemId: string; eventoId: string | null; depositoId: number | null };
      if (!item.depositoId) return { _tag: 'ok', valor: { semDeposito: true } };
      return { _tag: 'ok', valor: { tentativa: EVENTO, blingId: item.itemId === ITEM_A ? '901' : '902',
        quantidade: item.eventoId || item.itemId === ITEM_B ? 2 : 6, operacao: item.eventoId ? 'E' : 'S', depositoId: item.depositoId } };
    }
    if (operacao === 'criar') {
      return { _tag: 'ok', valor: { id: REMESSA, numero: 7, itens: [
        { itemId: ITEM_A, blingId: '901', quantidade: 6 },
        { itemId: ITEM_B, blingId: '902', quantidade: 2 },
      ] } };
    }
    if (operacao === 'devolucao') {
      return { _tag: 'ok', valor: { eventoId: EVENTO, itens: [{ itemId: ITEM_A, blingId: '901', quantidade: 2, bling: 'pendente' }] } };
    }
    return { _tag: 'ok', valor: null };
  });
  const lancar = vi.fn<PortasDaConsignacao['lancar']>(async (): Promise<EscritaRemota> => ({ _tag: 'EscritaAceita' }));
  const base: PortasDaConsignacao = {
    rpc,
    lancar,
    deposito: async () => ({ id: 5 }),
    pendentes: async () => ({ numero: 7, lancamentos: [] }),
    ...sobrescrever,
  };
  return { portas: base, rpc: (sobrescrever.rpc as typeof rpc | undefined) ?? rpc, lancar: (sobrescrever.lancar as typeof lancar | undefined) ?? lancar };
}

const nova = {
  clienteId: '55555555-5555-4555-8555-555555555555',
  itens: [{ produtoId: '66666666-6666-4666-8666-666666666666', quantidade: 6, precoUnitario: 12 }],
};

describe('criarRemessa', () => {
  it('grava a remessa, tira cada item do depósito do Bling e registra o desfecho', async () => {
    const { portas: p, rpc, lancar } = portas();
    const desfecho = await criarRemessa(p, scope, nova);

    expect(desfecho).toEqual({ _tag: 'ok', id: REMESSA, numero: 7, bling: { lancados: 2, indeterminados: 0, falhas: 0, semDeposito: false } });
    expect(lancar).toHaveBeenCalledWith('901', 5, 'S', 6, 'ORBITA: remessa em consignação nº 7');
    expect(rpc).toHaveBeenCalledWith(scope, 'registrar_bling', REMESSA, expect.objectContaining({ itemId: ITEM_A, eventoId: null, estado: 'lancado', tentativa: EVENTO }));
  });

  it('resposta perdida do Bling vira indeterminado, recusa vira falhou — nada é repetido sozinho', async () => {
    const lancar = vi.fn<PortasDaConsignacao['lancar']>()
      .mockResolvedValueOnce({ _tag: 'RemotoIndeterminado', causa: 'prazo_esgotado' })
      .mockResolvedValueOnce({ _tag: 'RemotoRecusou', status: 400 });
    const { portas: p, rpc } = portas({ lancar });
    const desfecho = await criarRemessa(p, scope, nova);

    expect(desfecho).toMatchObject({ bling: { lancados: 0, indeterminados: 1, falhas: 1 } });
    expect(lancar).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith(scope, 'registrar_bling', REMESSA, expect.objectContaining({ itemId: ITEM_A, eventoId: null, estado: 'indeterminado' }));
    expect(rpc).toHaveBeenCalledWith(scope, 'registrar_bling', REMESSA, expect.objectContaining({ itemId: ITEM_B, eventoId: null, estado: 'falhou' }));
  });

  it('com mais de um depósito no Bling não escolhe sozinho: tudo fica pendente', async () => {
    const { portas: p, lancar } = portas({ deposito: async () => null });
    const desfecho = await criarRemessa(p, scope, nova);

    expect(desfecho).toMatchObject({ bling: { semDeposito: true, lancados: 0 } });
    expect(lancar).not.toHaveBeenCalled();
  });

  it('recusa da regra (estoque insuficiente) não chega ao Bling', async () => {
    const rpc = vi.fn<PortasDaConsignacao['rpc']>(async () => ({ _tag: 'recusado', status: 409, mensagem: 'Estoque insuficiente para um dos produtos.' }));
    const { portas: p, lancar } = portas({ rpc });

    expect(await criarRemessa(p, scope, nova)).toEqual({ _tag: 'recusado', status: 409, mensagem: 'Estoque insuficiente para um dos produtos.' });
    expect(lancar).not.toHaveBeenCalled();
  });
});

describe('operarRemessa', () => {
  it('pagamento só passa pela RPC, sem Bling', async () => {
    const { portas: p, rpc, lancar } = portas();
    const desfecho = await operarRemessa(p, scope, REMESSA, { operacao: 'pagamento', valor: 50 });

    expect(desfecho).toEqual({ _tag: 'ok', id: REMESSA });
    expect(rpc).toHaveBeenCalledWith(scope, 'pagamento', REMESSA, { valor: 50 });
    expect(lancar).not.toHaveBeenCalled();
  });

  it('devolução devolve ao depósito do Bling com entrada', async () => {
    const { portas: p, rpc, lancar } = portas();
    await operarRemessa(p, scope, REMESSA, { operacao: 'devolucao', itens: [{ itemId: ITEM_A, quantidade: 2 }] });

    expect(lancar).toHaveBeenCalledWith('901', 5, 'E', 2, 'ORBITA: ajuste da consignação nº 7');
    expect(rpc).toHaveBeenCalledWith(scope, 'registrar_bling', REMESSA, expect.objectContaining({ itemId: ITEM_A, eventoId: EVENTO, estado: 'lancado' }));
  });

  it('conferência de lançamento indeterminado: "não entrou" volta a ser reenviável', async () => {
    const { portas: p, rpc, lancar } = portas();
    await operarRemessa(p, scope, REMESSA, { operacao: 'conferir_bling', itemId: ITEM_B, eventoId: null, entrou: false });

    expect(rpc).toHaveBeenCalledWith(scope, 'registrar_bling', REMESSA, { itemId: ITEM_B, eventoId: null, estado: 'falhou', conferido: true });
    expect(lancar).not.toHaveBeenCalled();
  });

  it('reenviar só lança o que está pendente ou falhou', async () => {
    const { portas: p, lancar } = portas({
      pendentes: async () => ({ numero: 7, lancamentos: [{ itemId: ITEM_B, blingId: '902', quantidade: 2, eventoId: null }] }),
    });
    const desfecho = await operarRemessa(p, scope, REMESSA, { operacao: 'reenviar_bling' });

    expect(desfecho).toMatchObject({ bling: { lancados: 1 } });
    expect(lancar).toHaveBeenCalledTimes(1);
    expect(lancar).toHaveBeenCalledWith('902', 5, 'S', 2, 'ORBITA: remessa em consignação nº 7');
  });
});
