import { describe, expect, it } from 'vitest';

import { naLoja, resumirRemessa, type Remessa } from './resumoDaRemessa';

const remessa: Remessa = {
  id: 'r', numero: 1, situacao: 'aberta', cliente: { id: 'c', nome: 'Loja' }, observacao: null,
  prazoAcerto: '2026-12-01', criadoEm: '2026-11-01T10:00:00Z',
  itens: [
    { id: 'a', produtoId: 'pa', nome: 'Rapé', codigo: null, enviada: 6, devolvida: 0, vendida: 4, precoUnitario: 12, blingSaida: 'lancado' },
    { id: 'b', produtoId: 'pb', nome: 'Kuripe', codigo: null, enviada: 2, devolvida: 1, vendida: 0, precoUnitario: 30, blingSaida: 'indeterminado' },
  ],
  eventos: [
    { id: 'e1', tipo: 'pagamento', data: '2026-11-10', valor: 20, formaPagamento: 'PIX', observacao: null, itens: [], criadoEm: '' },
    { id: 'e2', tipo: 'conferencia', data: '2026-11-20', valor: null, formaPagamento: null, observacao: null, itens: [], criadoEm: '' },
    { id: 'e3', tipo: 'devolucao', data: '2026-11-21', valor: null, formaPagamento: null, observacao: null,
      itens: [{ itemId: 'b', quantidade: 1, bling: 'falhou' }], criadoEm: '' },
  ],
};

describe('resumirRemessa', () => {
  it('na loja, vendido, recebido, a receber e em aberto', () => {
    const resumo = resumirRemessa(remessa, '2026-12-07');
    expect(naLoja(remessa.itens[0])).toBe(2);
    expect(resumo).toMatchObject({
      pecasNaLoja: 3,
      valorEnviado: 132,
      valorNaLoja: 54,
      valorVendido: 48,
      recebido: 20,
      aReceber: 28,
      emAberto: 82,
      ultimaConferencia: '2026-11-20',
      vencida: true,
    });
  });

  it('conta como pendência no Bling tudo o que não foi confirmado', () => {
    const resumo = resumirRemessa(remessa, '2026-11-01');
    expect(resumo.pendenciasNoBling).toBe(2);
    expect(resumo.indeterminadosNoBling).toBe(1);
    expect(resumo.vencida).toBe(false);
  });
});
