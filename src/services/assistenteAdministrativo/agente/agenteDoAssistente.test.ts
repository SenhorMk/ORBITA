import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import { criarAcoesDoPainel, type PortasDasAcoes } from '../acoes/acoesDoPainel';
import { consultarComAgente, MAXIMO_DE_ETAPAS, precisaConsultar } from './agenteDoAssistente';
import type { LeiturasDoAgente } from './leiturasDoAgente';

type Resultado = Awaited<ReturnType<MockLanguageModelV4['doGenerate']>>;
const uso = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const chamada = (toolName: string, input: unknown): Resultado => ({
  content: [{ type: 'tool-call', toolCallId: toolName + Math.random(), toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: uso, warnings: [],
}) as unknown as Resultado;
const texto = (t: string): Resultado => ({
  content: [{ type: 'text', text: t }], finishReason: { unified: 'stop', raw: 'stop' }, usage: uso, warnings: [],
}) as unknown as Resultado;

/** Modelo simulado que devolve uma resposta por etapa, em ordem (a última se repete). */
function modelo(...etapas: (Resultado | Error)[]) {
  let i = 0;
  return new MockLanguageModelV4({ doGenerate: async () => {
    const r = etapas[Math.min(i++, etapas.length - 1)];
    if (r instanceof Error) throw r;
    return r;
  } });
}

const pedidosDoWagner = [{ numero: '34', cliente: 'Wagner Cookies', situacao: 'Pendente', total: 150, data: '2026-12-01' }];
function leituras(sobrescrever: Partial<LeiturasDoAgente> = {}): LeiturasDoAgente & { filtros: unknown[] } {
  const filtros: unknown[] = [];
  return {
    filtros,
    buscarPedidos: async filtro => { filtros.push(filtro); return pedidosDoWagner; },
    buscarProdutos: async () => [],
    buscarContatos: async () => [],
    situacoes: async () => ['Em aberto', 'Atendido', 'Cancelado'],
    ...sobrescrever,
  };
}
const base = { sinal: new AbortController().signal, historico: [] };
beforeEach(() => { vi.stubEnv('ENCRYPTION_KEY', 'c'.repeat(64)); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('agente de consulta', () => {
  it('"deixa o pedido do wagner como entregue": busca o pedido e devolve o resumo e o 34 como verificado', async () => {
    const l = leituras();
    const m = modelo(chamada('buscar_pedidos', { numero: '', cliente: 'wagner', situacao: '' }), texto('ok'));
    const consulta = await consultarComAgente({ ...base, pergunta: 'deixa o pedido do wagner como entregue', leituras: l, modelo: m });
    expect(l.filtros).toEqual([{ numero: '', cliente: 'wagner', situacao: '' }]);
    expect(consulta?.contextoVerificado).toEqual(expect.arrayContaining(['34', 'Wagner Cookies']));
    expect(consulta?.resumo).toContain('buscar_pedidos');
    expect(consulta?.resumo).toContain('"numero":"34"');
  });

  it('com o contexto verificado, a prévia sai para o 34 mesmo sem o número na frase; sem ele, continua barrado', async () => {
    const scope = { organizationId: '0b3f9a3e-0000-4000-8000-000000000001', actorId: '0b3f9a3e-0000-4000-8000-0000000000a1', role: 'admin' } as unknown as VerifiedOrganizationScope;
    const pedido = { id: '11111111-1111-4111-8111-000000000034', numero: '34', status: 'Pendente', total: 150, data: '2026-12-01' };
    const portas = {
      situacoesDoBling: async () => [{ id: 6, nome: 'Em aberto' }, { id: 9, nome: 'Atendido' }],
      pedidosPorNumeros: async () => [pedido], agora: () => Date.parse('2026-12-02T12:00:00Z'),
    } as unknown as PortasDasAcoes;
    const intencao = { acao: 'mudar_situacao_pedidos' as const, numeros: ['34'], situacaoAtual: '', novaSituacao: 'entregue' };
    const pergunta = 'deixa o pedido do wagner como entregue';
    const comContexto = await criarAcoesDoPainel(portas).proporSituacao(scope, intencao, pergunta, ['Dados verificados pelo ORBITA: 34 | Wagner Cookies']);
    expect(comContexto.acao?.titulo).toBe('Mudar o pedido 34 para "Atendido"');
    const semContexto = await criarAcoesDoPainel(portas).proporSituacao(scope, intencao, pergunta);
    expect(semContexto.acao).toBeUndefined();
  });

  it('sem nada para consultar devolve null (o seletor decide só com a conversa)', async () => {
    expect(await consultarComAgente({ ...base, pergunta: 'quanto vendemos nos últimos 7 dias?', leituras: leituras(), modelo: modelo(texto('ok')) })).toBeNull();
  });

  it('erro do provedor (400, 429…) não derruba a pergunta: devolve null', async () => {
    expect(await consultarComAgente({ ...base, pergunta: 'pedido do wagner', leituras: leituras(), modelo: modelo(new Error('429')) })).toBeNull();
  });

  it('leitura com erro vira aviso para o modelo e nada entra como verificado', async () => {
    const l = leituras({ buscarPedidos: async () => { throw new Error('banco fora'); } });
    const consulta = await consultarComAgente({ ...base, pergunta: 'pedido do wagner', leituras: l,
      modelo: modelo(chamada('buscar_pedidos', { numero: '', cliente: 'wagner', situacao: '' }), texto('ok')) });
    expect(consulta?.resumo).toContain('Leitura indisponível');
    expect(consulta?.contextoVerificado).toEqual([]);
  });

  it('para no limite de etapas se o modelo só ficar lendo', async () => {
    let chamadas = 0;
    const l = leituras({ situacoes: async () => { chamadas++; return ['Atendido']; } });
    const consulta = await consultarComAgente({ ...base, pergunta: 'situações?', leituras: l, modelo: modelo(chamada('situacoes_do_bling', {})) });
    expect(chamadas).toBe(MAXIMO_DE_ETAPAS);
    expect(consulta?.contextoVerificado).toEqual(['Atendido']);
  });
});

describe('quando o agente roda', () => {
  it.each([
    ['deixa o pedido do Wagner como entregue', true],
    ['emite a nota do pedido da Maria', true],
    ['fatura os pedidos do Rafael', true],
    ['qual foi o último pedido?', true],
    ['muda o pedido 34 para atendido', false],
    ['emite a nota fiscal do pedido 34', false],
    ['mude todos os pedidos em aberto para atendido', false],
    ['muda o preço do rapé de cacau para 44,90', false],
    ['exclui o contato Rafael Shuru', false],
    ['quanto vendemos nos últimos 7 dias?', false],
  ])('%s → %s', (frase, esperado) => { expect(precisaConsultar(frase)).toBe(esperado); });
});
