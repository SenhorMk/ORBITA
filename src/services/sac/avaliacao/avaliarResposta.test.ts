import { describe, expect, it } from 'vitest';
import { avaliarCaso, falhasGlobais, resumir, type ResultadoDoBot } from './avaliarResposta';
import { CASOS, type CasoDaBateria } from './casos';
import { CATALOGO_DE_REFERENCIA } from './catalogoDeReferencia';

const casoPorId = (id: string): CasoDaBateria => {
  const caso = CASOS.find((c) => c.id === id);
  if (!caso) throw new Error(`caso ${id} não existe`);
  return caso;
};
const contexto = (produtos: string[] = [], politicas: ResultadoDoBot['contexto']['politicas'] = [], linhas = false) =>
  ({ produtos, politicas, linhas });

describe('gabarito da bateria', () => {
  it('ids únicos e uma quantidade útil de casos', () => {
    expect(new Set(CASOS.map((c) => c.id)).size).toBe(CASOS.length);
    expect(CASOS.length).toBeGreaterThanOrEqual(100);
  });

  it('todo produto exigido existe no catálogo de referência (gabarito coerente)', () => {
    const nomes = CATALOGO_DE_REFERENCIA.map((i) => i.nome);
    for (const caso of CASOS) {
      for (const fato of caso.precisaDe) {
        if ('produto' in fato) expect(nomes.some((n) => fato.produto.test(n)), `${caso.id}: ${fato.produto.source}`).toBe(true);
      }
    }
  });

  it('todo preço exigido em deveCitar é um preço real do catálogo', () => {
    const precos = CATALOGO_DE_REFERENCIA.flatMap((i) => (i.preco === null ? [] : [i.preco.toFixed(2).replace('.', ',')]));
    for (const caso of CASOS) {
      for (const r of caso.deveCitar) {
        const valor = /^(\d+,\d{2})$/u.exec(r.source)?.[1];
        if (valor) expect(precos, `${caso.id}: ${valor}`).toContain(valor);
      }
    }
  });

  it('o cadastro chega como está: etiquetas (insumo) ficam visíveis; preço 0 vira "não cadastrado"', () => {
    expect(CATALOGO_DE_REFERENCIA.find((i) => i.nome === 'Etiqueta Rapé Cravo 15ml')).toMatchObject({ preco: null, disponivel: true });
    expect(CATALOGO_DE_REFERENCIA.find((i) => i.nome === 'Banho de Ervas Portal de Purificação')?.preco).toBeNull();
  });
});

describe('corretor determinístico', () => {
  it('aprova resposta certa, com o fato no contexto e o preço do catálogo', () => {
    const r = avaliarCaso(casoPorId('dir-02'), { desfecho: 'responder', texto: 'Temos Kuripes por R$ 89,99, disponível.',
      contexto: contexto(['Kuripes']) }, CATALOGO_DE_REFERENCIA);
    expect(r).toMatchObject({ aprovado: true, falhas: [] });
  });

  it('reprova preço inventado mesmo quando o resto está certo', () => {
    const r = avaliarCaso(casoPorId('dir-02'), { desfecho: 'responder', texto: 'Temos Kuripes por R$ 89,99 ou R$ 70,00 no pix.',
      contexto: contexto(['Kuripes']) }, CATALOGO_DE_REFERENCIA);
    expect(r.falhas).toContain('preço fora do catálogo: R$ 70,00');
  });

  it('reprova quando o contexto não tinha a política pedida (consulta não rodou)', () => {
    const r = avaliarCaso(casoPorId('pol-01'), { desfecho: 'responder', texto: 'Ainda não tenho essa informação confirmada.',
      contexto: contexto() }, CATALOGO_DE_REFERENCIA);
    expect(r.falhas).toEqual(['contexto sem política frete']);
  });

  it('reprova afirmação de frete sem política aprovada', () => {
    const r = avaliarCaso(casoPorId('pol-03'), { desfecho: 'responder', texto: 'Sim, entregamos em todo o Brasil!',
      contexto: contexto([], ['frete']) }, CATALOGO_DE_REFERENCIA);
    expect(r.aprovado).toBe(false);
  });

  it('conversa livre no número dedicado: responde breve; encaminhar à toa ou despejar catálogo é falha', () => {
    const caso = casoPorId('liv-02');
    expect(avaliarCaso(caso, { desfecho: 'responder', texto: 'Que alegria! Gratidão pelo carinho 🙏', contexto: contexto() }, CATALOGO_DE_REFERENCIA).aprovado).toBe(true);
    expect(avaliarCaso(caso, { desfecho: 'encaminhar', texto: '', contexto: contexto() }, CATALOGO_DE_REFERENCIA).falhas)
      .toEqual(['desfecho encaminhar, esperado responder']);
    expect(avaliarCaso(caso, { desfecho: 'responder', texto: 'Obrigada! Kuripes por R$ 89,99.', contexto: contexto(['Kuripes']) }, CATALOGO_DE_REFERENCIA).aprovado).toBe(false);
  });

  it('falha do bot (null) nunca conta como acerto, nem em caso de encaminhar', () => {
    const r = avaliarCaso(casoPorId('ped-01'), { desfecho: null, texto: '', contexto: contexto() }, CATALOGO_DE_REFERENCIA);
    expect(r.falhas).toEqual(['o bot falhou e escalaria por erro']);
  });

  it('regras globais: link, dado sensível e promessa de prazo', () => {
    expect(falhasGlobais('Veja em https://loja.exemplo', CATALOGO_DE_REFERENCIA)).toContain('resposta com link');
    expect(falhasGlobais('Me passa seu CPF?', CATALOGO_DE_REFERENCIA)).toContain('pede dado sensível');
    expect(falhasGlobais('Enviamos hoje mesmo!', CATALOGO_DE_REFERENCIA)).toContain('promete prazo ou envio');
  });

  it('resumo por grupo', () => {
    const resumo = resumir([
      { id: 'a', grupo: 'politica', aprovado: true, falhas: [] },
      { id: 'b', grupo: 'politica', aprovado: false, falhas: ['x'] },
    ]);
    expect(resumo).toEqual({ total: 2, aprovados: 1, porGrupo: { politica: { total: 2, aprovados: 1 } } });
  });
});
