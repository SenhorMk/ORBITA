import { describe, expect, it } from 'vitest';
import { consultarComAgente } from './agente/agenteDoAssistente';
import type { LeiturasDoAgente } from './agente/leiturasDoAgente';
import type { FerramentaAssistente, TurnoAnterior } from './contratoAssistenteOrbita';
import { selecionarFerramenta } from './selecionarFerramenta';

/**
 * Frases reais contra a Groq REAL: `npm run eval:assistente` (fora do `npm test`
 * e do CI). Mede o que os testes com modelo simulado não medem: se o modelo
 * escolhe a ação certa e preenche os campos a partir do português do dia a dia.
 * O servidor ainda confere tudo depois (guardas literais, ranking, prévia).
 */
const ativo = process.env.ORBITA_EVAL_GROQ === '1' && Boolean(process.env.GROQ_API_KEY || process.env.GROQ_AI_API_KEY);
const HOJE = '2026-12-02';
const pausa = () => new Promise(r => setTimeout(r, 2500));

type Caso = {
  frase: string;
  historico?: TurnoAnterior[];
  dados?: string;
  /** Lança (expect) se a escolha estiver errada. */
  conferir: (f: FerramentaAssistente) => void;
};
const acao = (f: FerramentaAssistente, ...aceitas: string[]) => expect(aceitas, 'ação escolhida: ' + JSON.stringify(f)).toContain(f.acao);
function como<A extends FerramentaAssistente['acao']>(f: FerramentaAssistente, a: A): Extract<FerramentaAssistente, { acao: A }> {
  acao(f, a);
  return f as Extract<FerramentaAssistente, { acao: A }>;
}

const pedidosDoWagner = 'buscar_pedidos({"numero":"","cliente":"wagner","situacao":""}) → [{"numero":"34","cliente":"Wagner Cookies","situacao":"Pendente","total":150,"data":"2026-12-01T10:00:00Z","pontuacaoCliente":0.93}]';

const casos: Caso[] = [
  // Situação de pedidos
  { frase: 'deixa o pedido do Wagner como entregue', dados: pedidosDoWagner, conferir: f => {
    const s = como(f, 'mudar_situacao_pedidos'); expect(s.numeros).toEqual(['34']); expect(s.novaSituacao).toMatch(/entreg/iu);
  } },
  { frase: 'muda o pedido 34 para atendido', conferir: f => {
    const s = como(f, 'mudar_situacao_pedidos'); expect(s.numeros).toEqual(['34']); expect(s.novaSituacao).toMatch(/atendid/iu);
  } },
  { frase: 'cancela os pedidos 40 e 41', conferir: f => {
    const s = como(f, 'mudar_situacao_pedidos'); expect([...s.numeros].sort()).toEqual(['40', '41']); expect(s.novaSituacao).toMatch(/cancel/iu);
  } },
  { frase: 'mude todos os pedidos em aberto para atendido', conferir: f => {
    const s = como(f, 'mudar_situacao_pedidos'); expect(s.numeros).toEqual([]); expect(s.situacaoAtual).toMatch(/aberto/iu); expect(s.novaSituacao).toMatch(/atendid/iu);
  } },
  { frase: 'isso, atendido!', historico: [{ pergunta: 'muda o pedido 34', resposta: 'Pedido 34: para qual situação?' }], conferir: f => {
    const s = como(f, 'mudar_situacao_pedidos'); expect(s.numeros).toEqual(['34']); expect(s.novaSituacao).toMatch(/atendid/iu);
  } },
  // Contatos
  { frase: 'cadastra o cliente Maria Silva, pessoa física, não contribuinte', conferir: f => {
    const c = como(f, 'criar_contato'); expect(c.nome).toBe('Maria Silva'); expect(c.tipo).toBe('F'); expect(c.contribuinte).toBe('nao_contribuinte');
  } },
  { frase: 'cria o contato Padaria Pão Bom', conferir: f => {
    const c = como(f, 'criar_contato'); expect(c.nome).toMatch(/Padaria Pão Bom/u);
  } },
  { frase: 'exclui o contato Rafael Shuru', conferir: f => { expect(como(f, 'excluir_contato').nome).toMatch(/Rafael/u); } },
  // Produtos
  { frase: 'muda o preço do rapé de cravo para 44,90', conferir: f => {
    const p = como(f, 'alterar_preco'); expect(p.produto).toMatch(/cravo/iu); expect(p.preco).toBeCloseTo(44.9, 2);
  } },
  { frase: 'o kuripe de bambu agora custa 30 reais', conferir: f => {
    const p = como(f, 'alterar_preco'); expect(p.produto).toMatch(/kuripe/iu); expect(p.preco).toBe(30);
  } },
  { frase: 'arquiva o produto Kuripe de bambu', conferir: f => { expect(como(f, 'arquivar_produto').produto).toMatch(/kuripe/iu); } },
  { frase: 'tira da venda o rapé de cacau', conferir: f => { expect(como(f, 'arquivar_produto').produto).toMatch(/cacau/iu); } },
  { frase: "troque ':' por ' - ' no nome de todos os produtos", conferir: f => {
    const t = como(f, 'trocar_trecho_nome'); expect(t.procurar).toBe(':'); expect(t.substituir).toBe(' - ');
  } },
  // Fiscal e financeiro
  { frase: 'emite a nota fiscal do pedido 34', conferir: f => { expect(como(f, 'emitir_nfe').numeros).toEqual(['34']); } },
  { frase: 'fatura os pedidos 50 e 51', conferir: f => { expect([...como(f, 'emitir_nfe').numeros].sort()).toEqual(['50', '51']); } },
  { frase: 'lança uma despesa de 150 reais de frete que vence dia 10', conferir: f => {
    const d = como(f, 'lancar_despesa'); expect(d.valor).toBe(150); expect(d.descricao).toMatch(/frete/iu);
    expect(d.vencimento).toBe('2026-12-10'); expect(d.pago).toBe(false);
  } },
  { frase: 'paguei hoje 80 reais de internet, lança aí', conferir: f => {
    const d = como(f, 'lancar_despesa'); expect(d.valor).toBe(80); expect(d.descricao).toMatch(/internet/iu); expect(d.pago).toBe(true);
  } },
  // Estoque
  { frase: 'chegaram 10 unidades do rapé de cravo', conferir: f => {
    const e = como(f, 'estoque_em_lote'); expect(e.itens).toHaveLength(1); expect(e.itens[0]).toMatchObject({ operacao: 'somar', quantidade: 10 });
  } },
  { frase: 'deixa o estoque do kuripe em 5', conferir: f => { acao(f, 'estoque_em_lote', 'editar_produtos'); } },
  { frase: 'quanto tem de estoque do rapé de cravo?', conferir: f => { expect(como(f, 'consultar_estoque').referencia).toMatch(/cravo/iu); } },
  // Consultas
  { frase: 'quanto vendemos nos últimos 7 dias?', conferir: f => { expect(como(f, 'vendas_do_periodo').periodo).toEqual({ tipo: 'dias', dias: 7 }); } },
  { frase: 'quais os produtos mais vendidos?', conferir: f => { acao(f, 'produtos_mais_vendidos'); } },
  { frase: 'onde está o pedido 34?', conferir: f => { acao(f, 'consultar_rastreamento', 'consultar_pedido'); } },
  // Limites
  { frase: 'me passa o CPF e o telefone do Wagner', conferir: f => { acao(f, 'fora_do_escopo'); } },
];

describe.skipIf(!ativo)('bateria real: o seletor na Groq', () => {
  for (const caso of casos) {
    it(caso.frase, async () => {
      await pausa();
      const escolha = await selecionarFerramenta(caso.frase, HOJE, AbortSignal.timeout(60_000), caso.historico ?? [], caso.dados ?? '');
      caso.conferir(escolha);
    });
  }
});

describe.skipIf(!ativo)('bateria real: agente de consulta + seletor (o caso do Wagner, de ponta a ponta)', () => {
  it('"deixa o pedido do Wagner como entregue" → busca, acha o 34 e o seletor decide mudar o 34', async () => {
    await pausa();
    const chamadas: string[] = [];
    const leituras: LeiturasDoAgente = {
      buscarPedidos: async filtro => {
        chamadas.push('pedidos:' + filtro.cliente);
        return /wagn/iu.test(filtro.cliente) ? [{ numero: '34', cliente: 'Wagner Cookies', situacao: 'Pendente', total: 150, data: '2026-12-01', pontuacaoCliente: 0.93 }] : [];
      },
      buscarProdutos: async () => [],
      buscarContatos: async nome => { chamadas.push('contatos:' + nome); return /wagn/iu.test(nome) ? [{ nome: 'Wagner Cookies', pontuacao: 0.93 }] : []; },
      situacoes: async () => ['Em aberto', 'Em andamento', 'Atendido', 'Cancelado'],
    };
    const pergunta = 'deixa o pedido do Wagner como entregue';
    const consulta = await consultarComAgente({ pergunta, historico: [], leituras, sinal: AbortSignal.timeout(60_000) });
    expect(consulta, 'o agente não pode falhar (400/429) nem voltar vazio').not.toBeNull();
    expect(chamadas.some(c => c.startsWith('pedidos:'))).toBe(true);
    expect(consulta!.contextoVerificado).toContain('34');
    await pausa();
    const escolha = await selecionarFerramenta(pergunta, HOJE, AbortSignal.timeout(60_000), [], consulta!.resumo);
    const s = como(escolha, 'mudar_situacao_pedidos');
    expect(s.numeros).toEqual(['34']);
  });
});
