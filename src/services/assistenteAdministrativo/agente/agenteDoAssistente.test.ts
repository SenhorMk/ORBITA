import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import { criarAcoesDoPainel, type PortasDasAcoes } from '../acoes/acoesDoPainel';
import { executarAgente } from './agenteDoAssistente';
import type { LeiturasDoAgente } from './leiturasDoAgente';

type Resultado = Awaited<ReturnType<MockLanguageModelV4['doGenerate']>>;
const uso = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const chamada = (toolName: string, input: unknown, id = toolName): Resultado => ({
  content: [{ type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: uso, warnings: [],
}) as unknown as Resultado;
const texto = (t: string): Resultado => ({
  content: [{ type: 'text', text: t }], finishReason: { unified: 'stop', raw: 'stop' }, usage: uso, warnings: [],
}) as unknown as Resultado;

/** Modelo simulado que devolve uma resposta por etapa, em ordem. */
function modelo(...etapas: Resultado[]) {
  let i = 0;
  const prompts: unknown[] = [];
  return { prompts, mock: new MockLanguageModelV4({ doGenerate: async opcoes => { prompts.push(opcoes.prompt); return etapas[Math.min(i++, etapas.length - 1)]; } }) };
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
const base = { hoje: '2026-12-02', sinal: new AbortController().signal, historico: [] };
const decidirSituacao = { ferramenta: { acao: 'mudar_situacao_pedidos', numeros: ['34'], situacaoAtual: '', novaSituacao: 'entregue' } };

beforeEach(() => { vi.stubEnv('ENCRYPTION_KEY', 'b'.repeat(64)); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('agente de várias etapas', () => {
  it('"deixa o pedido do wagner como entregue": busca o pedido, decide e a prévia sai para o 34 → Atendido', async () => {
    const l = leituras();
    const m = modelo(chamada('buscar_pedidos', { numero: '', cliente: 'wagner', situacao: '' }), chamada('decidir', decidirSituacao));
    const pergunta = 'deixa o pedido do wagner que comprou cookies como entregue';
    const decisao = await executarAgente({ ...base, pergunta, leituras: l, modelo: m.mock });
    expect(l.filtros).toEqual([{ numero: '', cliente: 'wagner', situacao: '' }]);
    expect(decisao?.ferramenta).toEqual(decidirSituacao.ferramenta);
    expect(decisao?.contextoVerificado).toEqual(expect.arrayContaining(['34', 'Wagner Cookies']));

    // O número veio da leitura do servidor (não da frase): a trava aceita por estar no contexto verificado.
    const scope = { organizationId: '0b3f9a3e-0000-4000-8000-000000000001', actorId: '0b3f9a3e-0000-4000-8000-0000000000a1', role: 'admin' } as unknown as VerifiedOrganizationScope;
    const pedido = { id: '11111111-1111-4111-8111-000000000034', numero: '34', status: 'Pendente', total: 150, data: '2026-12-01' };
    const portas = {
      situacoesDoBling: async () => [{ id: 6, nome: 'Em aberto' }, { id: 9, nome: 'Atendido' }],
      pedidosPorNumeros: async () => [pedido], agora: () => Date.parse('2026-12-02T12:00:00Z'),
    } as unknown as PortasDasAcoes;
    const contexto = ['Dados verificados pelo ORBITA: ' + decisao!.contextoVerificado.join(' | ')];
    const previa = await criarAcoesDoPainel(portas).proporSituacao(scope, decisao!.ferramenta as never, pergunta, contexto);
    expect(previa.acao?.titulo).toBe('Mudar o pedido 34 para "Atendido"');
  });

  it('sem leitura, o mesmo número inventado continua barrado', async () => {
    const scope = { organizationId: '0b3f9a3e-0000-4000-8000-000000000001', actorId: '0b3f9a3e-0000-4000-8000-0000000000a1', role: 'admin' } as unknown as VerifiedOrganizationScope;
    const portas = { situacoesDoBling: async () => [{ id: 9, nome: 'Atendido' }], agora: () => 0 } as unknown as PortasDasAcoes;
    const r = await criarAcoesDoPainel(portas).proporSituacao(scope, decidirSituacao.ferramenta as never, 'deixa o pedido do wagner como entregue');
    expect(r.acao).toBeUndefined();
  });

  it('leitura com erro não derruba o agente: ele recebe o aviso e decide', async () => {
    const l = leituras({ buscarPedidos: async () => { throw new Error('banco fora'); } });
    const m = modelo(chamada('buscar_pedidos', { numero: '', cliente: 'wagner', situacao: '' }),
      chamada('decidir', { ferramenta: { acao: 'esclarecer', assunto: 'pedidos', pergunta: 'Qual o número do pedido?' } }));
    const decisao = await executarAgente({ ...base, pergunta: 'muda o pedido do wagner', leituras: l, modelo: m.mock });
    expect(decisao?.ferramenta).toEqual({ acao: 'esclarecer', assunto: 'pedidos', pergunta: 'Qual o número do pedido?' });
    expect(decisao?.contextoVerificado).not.toContain('34');
  });

  it('sem decisão válida devolve null (a rota usa o seletor de uma etapa)', async () => {
    expect(await executarAgente({ ...base, pergunta: 'oi', leituras: leituras(), modelo: modelo(texto('olá!')).mock })).toBeNull();
    const invalida = modelo(chamada('decidir', { ferramenta: { acao: 'apagar_tudo' } }));
    expect(await executarAgente({ ...base, pergunta: 'apague tudo', leituras: leituras(), modelo: invalida.mock })).toBeNull();
  });

  it('para no limite de etapas se o modelo só ficar lendo', async () => {
    const l = leituras();
    const m = modelo(chamada('situacoes_do_bling', {}));
    expect(await executarAgente({ ...base, pergunta: 'quais situações?', leituras: l, modelo: m.mock })).toBeNull();
    expect(m.prompts.length).toBe(6);
  });
});
