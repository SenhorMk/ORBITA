import { describe, expect, it } from 'vitest';
import { alvosParaLer, resumoDaAtividade, SEM_ALVOS, type AlvosLidos, type EventoParaResumo } from './resumoDaAtividade';

const TEPI = 'a85334d9-5bf9-4290-844b-7710e915fd03';
const alvos: AlvosLidos = {
  produtos: new Map([[TEPI, 'Tepi de Bambu (HX-TEPI-01)']]),
  contatos: new Map([['c1', 'Maria Souza']]),
  pedidos: new Map([['p1', '1042']]),
};
const evento = (o: Partial<EventoParaResumo>): EventoParaResumo => ({ acao: 'catalog.product_saved', recurso: 'produto', recursoId: TEPI, metadata: {}, ...o });
const doAssistente = (metadata: Record<string, unknown>, o: Partial<EventoParaResumo> = {}) =>
  evento({ acao: 'catalog.assistant_product_edit', metadata, ...o });

describe('resumo do histórico: o que foi feito, e onde', () => {
  it('resultado de edição pelo assistente diz o campo, o produto e o desfecho', () => {
    expect(resumoDaAtividade(doAssistente({ etapa: 'resultado', estado: 'aplicado', campo: 'estoque' }), alvos))
      .toBe('Estoque de Tepi de Bambu (HX-TEPI-01): alteração aplicada no Bling.');
    expect(resumoDaAtividade(doAssistente({ etapa: 'resultado', estado: 'alterado_apos_previa', campo: 'nome' }), alvos))
      .toBe('Nome de Tepi de Bambu (HX-TEPI-01): não enviado, o produto mudou depois da prévia.');
  });

  it('confirmação conta os produtos; produto apagado não vira UUID', () => {
    expect(resumoDaAtividade(doAssistente({ etapa: 'confirmada', quantidade: 3 }, { recurso: 'proposta_produtos', recursoId: 'k' }), alvos))
      .toBe('Confirmou alterações em 3 produtos.');
    expect(resumoDaAtividade(doAssistente({ etapa: 'resultado', estado: 'recusado', campo: 'estoque' }, { recursoId: 'sumiu' }), alvos))
      .toBe('Estoque de um produto que não existe mais: o Bling recusou a alteração.');
  });

  it('as outras ações ganham o nome do produto, do contato ou o número do pedido', () => {
    expect(resumoDaAtividade(evento({}), alvos)).toBe('Produto: Tepi de Bambu (HX-TEPI-01).');
    expect(resumoDaAtividade(evento({ acao: 'customer.contact_saved', recurso: 'cliente', recursoId: 'c1' }), alvos)).toBe('Contato: Maria Souza.');
    expect(resumoDaAtividade(evento({ acao: 'order.status_changed', recurso: 'pedido', recursoId: 'p1' }), alvos)).toBe('Pedido nº 1042.');
    expect(resumoDaAtividade(evento({ acao: 'customer.contact_deleted', recurso: 'cliente', recursoId: 'c9' }), alvos)).toBe('O contato não existe mais no ORBITA.');
    expect(resumoDaAtividade(evento({ acao: 'auth.login_success', recurso: 'sessao', recursoId: 'x' }), SEM_ALVOS)).toBeNull();
  });

  it('texto livre da metadata nunca aparece', () => {
    const resumo = resumoDaAtividade(doAssistente({ etapa: 'resultado', estado: 'aplicado', campo: 'Maria <script>', valor: 'segredo' }), alvos);
    expect(resumo).toBe('Cadastro de Tepi de Bambu (HX-TEPI-01): alteração aplicada no Bling.');
  });

  it('lê nomes só das tabelas certas, sem repetir ids', () => {
    expect(alvosParaLer([evento({}), evento({}), evento({ recurso: 'contato', recursoId: 'c1' }), evento({ recurso: 'pedido', recursoId: 'p1' }),
      evento({ recurso: 'sessao', recursoId: 's' }), evento({ recursoId: null })]))
      .toEqual({ produtos: [TEPI], contatos: ['c1'], pedidos: ['p1'] });
  });
});
