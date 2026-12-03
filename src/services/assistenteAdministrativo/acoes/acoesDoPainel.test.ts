import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import { criarAcoesDoPainel, escolherSituacao, estadoDaRota, statusCanonicos, type PedidoLocal, type PortasDasAcoes } from './acoesDoPainel';
import { assinarProposta, verificarProposta } from './propostaAssinada';

const scope = {
  organizationId: '0b3f9a3e-0000-4000-8000-000000000001', actorId: '0b3f9a3e-0000-4000-8000-0000000000a1',
  role: 'admin', capabilities: ['organization:access', 'organization:manage'],
} as unknown as VerifiedOrganizationScope;
const membro = { ...scope, role: 'member', capabilities: ['organization:access'] } as unknown as VerifiedOrganizationScope;
const situacoes = [{ id: 6, nome: 'Em aberto' }, { id: 9, nome: 'Atendido' }, { id: 12, nome: 'Cancelado' }, { id: 15, nome: 'Em andamento' }];
const p = (n: number, status = 'Pendente'): PedidoLocal => ({
  id: '11111111-1111-4111-8111-' + String(n).padStart(12, '0'), numero: String(n), status, total: 70, data: '2026-12-01',
});
const AGORA = Date.parse('2026-12-02T12:00:00Z');
const naoUsada = async (): Promise<never> => { throw new Error('não usada neste teste'); };
const portasComplementaresVazias = {
  produtosAtivos: naoUsada, obrigatoriosDoBling: naoUsada, contatos: naoUsada, pedidosParaNfe: naoUsada,
  hoje: () => '2026-12-02', novaChave: () => '00000000-0000-4000-8000-000000000000',
  categorias: naoUsada, salvarProduto: naoUsada, arquivarProduto: naoUsada, emitirNfe: naoUsada, excluirContato: naoUsada, lancarDespesa: naoUsada,
};

function ambiente(pedidos: PedidoLocal[] = [p(101), p(102), p(103, 'Atendido')]) {
  const status = new Map(pedidos.map(x => [x.id, x.status]));
  const chamadas: { rota: string; corpo: unknown }[] = [];
  let respostaDaRota = { status: 200, corpo: { success: true } as Record<string, unknown> };
  const portas: PortasDasAcoes = {
    situacoesDoBling: async () => situacoes,
    pedidosPorNumeros: async numeros => pedidos.filter(x => numeros.includes(x.numero ?? '')),
    pedidosPorStatus: async (lista, limite) => pedidos.filter(x => lista.includes(x.status ?? '')).slice(0, limite),
    statusAtual: async id => status.has(id) ? status.get(id) ?? '' : undefined,
    contatoExistente: async nome => nome === 'Maria Existente',
    mudarSituacao: async (pedidoId, situacao) => {
      chamadas.push({ rota: 'status', corpo: { pedidoId, situacao } });
      if (respostaDaRota.status === 200) status.set(pedidoId, 'Atendido');
      return respostaDaRota;
    },
    criarContato: async dados => { chamadas.push({ rota: 'cliente', corpo: dados }); return respostaDaRota; },
    agora: () => AGORA,
    ...portasComplementaresVazias,
  };
  return { portas, chamadas, status, acoes: criarAcoesDoPainel(portas), definirResposta: (r: typeof respostaDaRota) => { respostaDaRota = r; } };
}

beforeEach(() => { vi.stubEnv('ENCRYPTION_KEY', 'a'.repeat(64)); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('proposta assinada', () => {
  it('só vale para a mesma organização e pessoa, intacta e dentro da validade', () => {
    const { token } = assinarProposta(scope, { x: 1 }, AGORA);
    expect(verificarProposta(scope, token, AGORA)).toMatchObject({ _tag: 'valida', conteudo: { x: 1 } });
    expect(verificarProposta({ ...scope, actorId: '0b3f9a3e-0000-4000-8000-0000000000b2' }, token, AGORA)._tag).toBe('de_outra_pessoa');
    expect(verificarProposta(scope, token, AGORA + 11 * 60_000)._tag).toBe('expirada');
    const [corpo, sig] = token.split('.');
    const adulterado = Buffer.from(Buffer.from(corpo, 'base64url').toString().replace('"x":1', '"x":2')).toString('base64url');
    expect(verificarProposta(scope, adulterado + '.' + sig, AGORA)._tag).toBe('invalida');
    expect(verificarProposta(scope, 'lixo', AGORA)._tag).toBe('invalida');
  });
  it('falha fechada sem chave configurada', () => {
    const { token } = assinarProposta(scope, {}, AGORA);
    vi.stubEnv('ENCRYPTION_KEY', '');
    expect(verificarProposta(scope, token, AGORA)._tag).toBe('invalida');
  });
});

describe('mudar situação de pedidos', () => {
  it('"todos os pedidos em aberto para atendido": prévia só com os que mudam, sem chamar a rota', async () => {
    const a = ambiente();
    const r = await a.acoes.proporSituacao(scope, { acao: 'mudar_situacao_pedidos', numeros: [], situacaoAtual: 'em aberto', novaSituacao: 'atendido' },
      'mude todos os pedidos em aberto para atendido');
    expect(r.acao?.titulo).toBe('Mudar 2 pedidos para "Atendido"');
    expect(r.acao?.itens.map(i => i.de)).toEqual(['Pendente', 'Pendente']);
    expect(a.chamadas).toEqual([]);
  });
  it('confirmar chama a rota do painel por pedido e não reenvia o que já mudou', async () => {
    const a = ambiente();
    const previa = await a.acoes.proporSituacao(scope, { acao: 'mudar_situacao_pedidos', numeros: ['101', '102'], situacaoAtual: '', novaSituacao: 'atendido' },
      'mude os pedidos 101 e 102 para atendido');
    a.status.set(p(102).id, 'Atendido'); // outra pessoa mudou depois da prévia
    const r = await a.acoes.confirmar(scope, previa.acao!.token);
    expect(r.resultadosAcao?.map(x => x.estado)).toEqual(['aplicado', 'ja_estava']);
    expect(a.chamadas).toEqual([{ rota: 'status', corpo: { pedidoId: p(101).id, situacao: { id: 9, nome: 'Atendido' } } }]);
    // Segundo clique: nada é reenviado.
    const de_novo = await a.acoes.confirmar(scope, previa.acao!.token);
    expect(de_novo.resultadosAcao?.map(x => x.estado)).toEqual(['ja_estava', 'ja_estava']);
    expect(a.chamadas).toHaveLength(1);
  });
  it('não aceita números nem situações que não estão na frase, nem lote sem "todos"', async () => {
    const a = ambiente();
    const inventado = await a.acoes.proporSituacao(scope, { acao: 'mudar_situacao_pedidos', numeros: ['999'], situacaoAtual: '', novaSituacao: 'atendido' }, 'mude o pedido 101 para atendido');
    const semTodos = await a.acoes.proporSituacao(scope, { acao: 'mudar_situacao_pedidos', numeros: [], situacaoAtual: 'em aberto', novaSituacao: 'atendido' }, 'mude os pedidos em aberto para atendido');
    expect(inventado.acao).toBeUndefined();
    expect(semTodos.acao).toBeUndefined();
    expect(semTodos.mensagem).toContain('todos');
  });
  it('situação inexistente no Bling lista as disponíveis', async () => {
    const r = await ambiente().acoes.proporSituacao(scope, { acao: 'mudar_situacao_pedidos', numeros: [], situacaoAtual: 'em aberto', novaSituacao: 'arquivado' },
      'mude todos os pedidos em aberto para arquivado');
    expect(r.acao).toBeUndefined();
    expect(r.sugestoes).toEqual(['mude todos os pedidos em aberto para Em aberto', 'mude todos os pedidos em aberto para Atendido',
      'mude todos os pedidos em aberto para Cancelado', 'mude todos os pedidos em aberto para Em andamento']);
  });
  it('resposta incerta da rota vira indeterminado, nunca sucesso', async () => {
    const a = ambiente();
    const previa = await a.acoes.proporSituacao(scope, { acao: 'mudar_situacao_pedidos', numeros: ['101'], situacaoAtual: '', novaSituacao: 'atendido' }, 'pedido 101 para atendido');
    a.definirResposta({ status: 502, corpo: { success: false, error: 'O Bling não confirmou.', reconciliacao: { motivo: 'bling_sem_confirmacao' } } });
    const r = await a.acoes.confirmar(scope, previa.acao!.token);
    expect(r.resultadosAcao?.[0].estado).toBe('indeterminado');
  });
  it('membro sem gestão não prepara nem confirma', async () => {
    const a = ambiente();
    const r = await a.acoes.proporSituacao(membro, { acao: 'mudar_situacao_pedidos', numeros: ['101'], situacaoAtual: '', novaSituacao: 'atendido' }, 'pedido 101 para atendido');
    expect(r.acao).toBeUndefined();
    const { token } = assinarProposta(membro, {}, AGORA);
    expect((await a.acoes.confirmar(membro, token)).resultadosAcao).toBeUndefined();
  });
});

describe('criar contato', () => {
  it('prévia com os dados fiscais escritos; confirmar chama a rota de clientes', async () => {
    const a = ambiente();
    const previa = await a.acoes.proporContato(scope, { acao: 'criar_contato', nome: 'Luan Acre', tipo: 'F', contribuinte: 'nao_contribuinte' },
      'crie um contato novo com o nome Luan Acre, pessoa fisica e não contribuinte');
    expect(previa.acao?.itens).toEqual([{ ref: 'contato', rotulo: 'Luan Acre', para: 'Pessoa física · Não contribuinte' }]);
    expect(a.chamadas).toEqual([]);
    const r = await a.acoes.confirmar(scope, previa.acao!.token);
    expect(r.resultadosAcao?.[0].estado).toBe('aplicado');
    expect(a.chamadas).toEqual([{ rota: 'cliente', corpo: { nome: 'Luan Acre', tipo: 'F', indicadorIe: 9 } }]);
  });
  it('não deduz tipo de pessoa nem contribuinte, mesmo se o modelo inventar', async () => {
    const r = await ambiente().acoes.proporContato(scope, { acao: 'criar_contato', nome: 'Luan Acre', tipo: 'F', contribuinte: 'nao_contribuinte' }, 'crie o contato Luan Acre');
    expect(r.acao).toBeUndefined();
    expect(r.sugestoes?.[0]).toBe('crie o contato Luan Acre, pessoa física, não contribuinte');
  });
  it('avisa quando já existe contato com o mesmo nome', async () => {
    const r = await ambiente().acoes.proporContato(scope, { acao: 'criar_contato', nome: 'Maria Existente', tipo: 'J', contribuinte: 'contribuinte' },
      'cadastre Maria Existente, pessoa jurídica, contribuinte');
    expect(r.acao?.avisos[0]).toContain('Já existe');
  });
});

describe('auxiliares', () => {
  it('reconhece situações e status', () => {
    expect(statusCanonicos('em aberto')).toEqual(['Pendente', 'Aberto']);
    expect(statusCanonicos('atendido')).toEqual(['Atendido']);
    expect(statusCanonicos('xpto')).toBeNull();
    expect(escolherSituacao('atendido', situacoes)?.id).toBe(9);
    expect(escolherSituacao('aberto', situacoes)?.id).toBe(6);
    expect(escolherSituacao('em', situacoes)).toBeNull();
  });
  it('traduz a resposta da rota', () => {
    expect(estadoDaRota({ status: 200, corpo: { success: true, warning: 'estoque pendente' } })).toEqual({ estado: 'aplicado', detalhe: 'estoque pendente' });
    expect(estadoDaRota({ status: 400, corpo: { success: false, error: 'Situação inválida' } })).toEqual({ estado: 'recusado', detalhe: 'Situação inválida' });
    expect(estadoDaRota({ status: 503, corpo: null }).estado).toBe('indeterminado');
  });
});

describe('frases reais (print de 02/12)', () => {
  const pedidos = () => [p(3), p(34), p(35)];
  const intencao = (numeros: string[], novaSituacao: string) =>
    ({ acao: 'mudar_situacao_pedidos' as const, numeros, situacaoAtual: '', novaSituacao });

  it('"mude o status do pedido 3": pergunta a situação, com um botão por situação do Bling', async () => {
    const r = await ambiente(pedidos()).acoes.proporSituacao(scope, intencao(['3'], ''), 'mude o status do pedido 3');
    expect(r.mensagem).toBe('Pedido 3: para qual situação?');
    expect(r.sugestoes).toContain('mude o pedido 3 para Atendido');
    expect(r.acao).toBeUndefined();
  });

  it('o botão da sugestão vira a prévia direto', async () => {
    const r = await ambiente(pedidos()).acoes.proporSituacao(scope, intencao(['3'], 'Atendido'), 'mude o pedido 3 para Atendido', ['mude o status do pedido 3']);
    expect(r.acao?.titulo).toBe('Mudar o pedido 3 para "Atendido"');
  });

  it('"…pedido 34 aqui wagner… deixe como entregue": entende entregue = Atendido e já mostra a prévia', async () => {
    const r = await ambiente(pedidos()).acoes.proporSituacao(scope, intencao(['34'], 'entregue'),
      'olha o pedido 34 aqui wagner q comprou coolkies preciso que deixe como entregue');
    expect(r.acao?.titulo).toBe('Mudar o pedido 34 para "Atendido"');
    expect(r.acao?.avisos[0]).toBe('No seu Bling, "entregue" corresponde à situação "Atendido".');
  });

  it('"isso, atendido!" completa o pedido 34 citado na mensagem anterior', async () => {
    const r = await ambiente(pedidos()).acoes.proporSituacao(scope, intencao(['34'], 'atendido'), 'isso, atendido!',
      ['olha o pedido 34 aqui wagner q comprou coolkies preciso que deixe como entregue']);
    expect(r.acao?.itens.map(i => i.rotulo.replace(/\s/gu, ' '))).toEqual(['Pedido 34 · 01/12/2026 · R$ 70,00']);
  });

  it('o contato completado pelo botão sugerido vira prévia', async () => {
    const r = await ambiente().acoes.proporContato(scope, { acao: 'criar_contato', nome: 'Luan Acre', tipo: 'F', contribuinte: 'nao_contribuinte' },
      'crie o contato Luan Acre, pessoa física, não contribuinte', ['crie o contato Luan Acre']);
    expect(r.acao?.itens[0].para).toBe('Pessoa física · Não contribuinte');
  });
});
