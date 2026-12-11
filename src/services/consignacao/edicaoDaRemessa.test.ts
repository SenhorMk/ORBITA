import { describe, expect, it, vi } from 'vitest';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import { operarRemessa, operacaoDaRemessaSchema, type PortasDaConsignacao } from './consignacao';

const id = '11111111-1111-4111-8111-111111111111';
const scope = { organizationId: id, actorId: id } as VerifiedOrganizationScope;

describe('edição da remessa', () => {
  it('aceita edição completa com revisão e rejeita uma edição sem revisão', () => {
    const pedido = { operacao: 'editar', revisao: 0, clienteId: id, itens: [{ produtoId: id, quantidade: 3, precoUnitario: 15 }] };
    expect(operacaoDaRemessaSchema.safeParse(pedido).success).toBe(true);
    expect(operacaoDaRemessaSchema.safeParse({ ...pedido, revisao: undefined }).success).toBe(false);
  });

  it('uma edição recusada pelo banco não lança estoque no Bling', async () => {
    const lancar = vi.fn();
    const portas: PortasDaConsignacao = {
      rpc: async () => ({ _tag: 'recusado', status: 409, mensagem: 'A consignação já recebeu pagamento.' }),
      deposito: async () => ({ id: 5 }), pendentes: async () => ({ numero: 1, lancamentos: [] }), lancar,
    };
    const pedido = operacaoDaRemessaSchema.parse({ operacao: 'editar', revisao: 0, clienteId: id, itens: [{ produtoId: id, quantidade: 3, precoUnitario: 15 }] });
    expect(await operarRemessa(portas, scope, id, pedido)).toMatchObject({ _tag: 'recusado', status: 409 });
    expect(lancar).not.toHaveBeenCalled();
  });

  it('lança apenas a diferença devolvida pela edição, após reservar a tentativa', async () => {
    const lancar = vi.fn<PortasDaConsignacao['lancar']>(async () => ({ _tag: 'EscritaAceita', lancamentoId: '777' }));
    const operacoes: string[] = [];
    const portas: PortasDaConsignacao = {
      async rpc(_scope, operacao) {
        operacoes.push(operacao);
        if (operacao === 'verificar_bling') return { _tag: 'ok', valor: { pendencias: 0, indeterminados: 0 } };
        if (operacao === 'editar') return { _tag: 'ok', valor: { numero: 1, itens: [{ itemId: id, eventoId: id, blingId: '901', quantidade: 2 }] } };
        if (operacao === 'reivindicar_bling') return { _tag: 'ok', valor: { tentativa: id, blingId: '901', quantidade: 2, operacao: 'E', depositoId: 5 } };
        return { _tag: 'ok', valor: null };
      },
      deposito: async () => ({ id: 5 }), pendentes: async () => null, lancar,
    };
    const pedido = operacaoDaRemessaSchema.parse({ operacao: 'editar', revisao: 0, clienteId: id, itens: [{ produtoId: id, quantidade: 4, precoUnitario: 15 }] });
    expect(await operarRemessa(portas, scope, id, pedido)).toMatchObject({ _tag: 'ok', bling: { lancados: 1 } });
    expect(lancar).toHaveBeenCalledWith('901', 5, 'E', 2, 'ORBITA: ajuste da consignação nº 1');
    expect(operacoes).toEqual(['editar', 'reivindicar_bling', 'registrar_bling', 'verificar_bling']);
  });

  it('não repete uma tentativa já reivindicada por outro envio', async () => {
    const lancar = vi.fn();
    const portas: PortasDaConsignacao = {
      rpc: async () => ({ _tag: 'ok', valor: null }),
      deposito: async () => ({ id: 5 }), lancar,
      pendentes: async () => ({ numero: 1, lancamentos: [{ itemId: id, eventoId: null, blingId: '901', quantidade: 6 }] }),
    };
    await operarRemessa(portas, scope, id, { operacao: 'reenviar_bling' });
    expect(lancar).not.toHaveBeenCalled();
  });

  it('explica uma recusa de permissão sem expor resposta bruta do provedor', async () => {
    const registros: unknown[] = [];
    const portas: PortasDaConsignacao = {
      async rpc(_scope, operacao, _id, dados) {
        if (operacao === 'verificar_bling') return { _tag: 'ok', valor: { pendencias: 0, indeterminados: 0 } };
        if (operacao === 'reivindicar_bling') return { _tag: 'ok', valor: { tentativa: id, blingId: '901', quantidade: 3, operacao: 'S', depositoId: 5 } };
        registros.push(dados);
        return { _tag: 'ok', valor: null };
      },
      deposito: async () => ({ id: 5 }),
      lancar: async () => ({ _tag: 'RemotoRecusou', status: 403 }),
      pendentes: async () => ({ numero: 1, lancamentos: [{ itemId: id, eventoId: null, blingId: '901', quantidade: 3 }] }),
    };
    const resultado = await operarRemessa(portas, scope, id, { operacao: 'reenviar_bling' });
    expect(resultado).toMatchObject({ _tag: 'integracao_bloqueada', bling: { falhas: 1, motivos: ['O Bling não autorizou movimentar estoque. Confira as permissões da integração.'] } });
    expect(registros).toContainEqual(expect.objectContaining({ estado: 'falhou', tentativa: id,
      motivo: 'O Bling não autorizou movimentar estoque. Confira as permissões da integração.' }));
  });

  it('resultado aceito cujo registro falhou permanece indeterminado para a tela', async () => {
    const portas: PortasDaConsignacao = {
      async rpc(_scope, operacao) {
        if (operacao === 'verificar_bling') return { _tag: 'ok', valor: { pendencias: 0, indeterminados: 0 } };
        if (operacao === 'reivindicar_bling') return { _tag: 'ok', valor: { tentativa: id, blingId: '901', quantidade: 3, operacao: 'S', depositoId: 5 } };
        return { _tag: 'indisponivel' };
      },
      deposito: async () => ({ id: 5 }), lancar: async () => ({ _tag: 'EscritaAceita', lancamentoId: '777' }),
      pendentes: async () => ({ numero: 1, lancamentos: [{ itemId: id, eventoId: null, blingId: '901', quantidade: 3 }] }),
    };
    expect(await operarRemessa(portas, scope, id, { operacao: 'reenviar_bling' }))
      .toMatchObject({ _tag: 'integracao_bloqueada', bling: { indeterminados: 1, falhas: 0, lancados: 0 } });
  });
});
