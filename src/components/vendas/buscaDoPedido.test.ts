import { describe, expect, it } from 'vitest';

import { buscarClientes, buscarProdutosDoPedido, disponivelDoProduto } from './buscaDoPedido';

const produtos = [
  { id: '1', nome: 'Etiqueta Kumbaya Portal de Luz', codigo: 'ETQ-KUM-LUZ', estoque: 17, estoque_reservado: 0 },
  { id: '2', nome: 'Etiqueta Kumbaya Portal da Harmonia', codigo: 'ETQ-KUM-HAR', estoque: 19, estoque_reservado: 0 },
  { id: '3', nome: 'Rapé de Canela de Velho 30ml', codigo: 'HX-RAP-CAN30', estoque: 5, estoque_reservado: 5 },
  { id: '4', nome: 'Kuripe de Bambu', codigo: 'HX-ACE-KUR', estoque: 24, estoque_reservado: 0 },
];

const clientes = [
  { id: 'a', nome: 'Loja Natureza Viva', cpf_cnpj: '12.345.678/0001-90', telefone: '(11) 98888-7777' },
  { id: 'b', nome: 'Maria Aparecida Souza', cpf_cnpj: '123.456.789-00', telefone: null },
  { id: 'c', nome: 'Empório Sagrado', cpf_cnpj: null, telefone: '21 97777-1234' },
];

describe('buscarProdutosDoPedido', () => {
  it('acha pelo pedaço do nome que a pessoa lembra', () => {
    expect(buscarProdutosDoPedido('kumbaya', produtos).map(p => p.id)).toEqual(expect.arrayContaining(['1', '2']));
  });

  it('tolera acento, plural e palavra fora de ordem', () => {
    expect(buscarProdutosDoPedido('rape canela', produtos)[0].id).toBe('3');
    expect(buscarProdutosDoPedido('kuripes', produtos)[0].id).toBe('4');
  });

  it('acha pelo SKU, inteiro ou em parte', () => {
    expect(buscarProdutosDoPedido('HX-ACE-KUR', produtos)[0].id).toBe('4');
    expect(buscarProdutosDoPedido('kum-har', produtos)[0].id).toBe('2');
  });

  it('pedaço do meio de uma palavra ainda aparece', () => {
    expect(buscarProdutosDoPedido('umba', produtos).map(p => p.id)).toEqual(expect.arrayContaining(['1', '2']));
  });

  it('não busca com uma letra só', () => {
    expect(buscarProdutosDoPedido('k', produtos)).toEqual([]);
  });

  it('o saldo disponível desconta a reserva', () => {
    expect(disponivelDoProduto(produtos[2])).toBe(0);
    expect(disponivelDoProduto(produtos[0])).toBe(17);
  });
});

describe('buscarClientes', () => {
  it('sem texto mostra os primeiros', () => {
    expect(buscarClientes('', clientes, 2).map(c => c.id)).toEqual(['a', 'b']);
  });

  it('acha pelo nome com erro pequeno e sem acento', () => {
    expect(buscarClientes('emporio', clientes)[0].id).toBe('c');
    expect(buscarClientes('aparecda', clientes)[0].id).toBe('b');
  });

  it('número busca no documento e no telefone, ignorando pontuação', () => {
    expect(buscarClientes('12345678', clientes).map(c => c.id)).toEqual(['a', 'b']);
    expect(buscarClientes('97777', clientes).map(c => c.id)).toEqual(['c']);
    expect(buscarClientes('(11) 98888', clientes).map(c => c.id)).toEqual(['a']);
  });
});
