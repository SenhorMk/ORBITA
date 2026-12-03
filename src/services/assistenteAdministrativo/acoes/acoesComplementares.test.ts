import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import { criarAcoesDoPainel, type PortasDasAcoes } from './acoesDoPainel';
import { valoresCitados, type PedidoParaNfe, type ProdutoDaAcao } from './acoesComplementares';
import type { RespostaDaRota } from './respostaDaRota';

const AGORA = Date.parse('2026-12-02T12:00:00Z');
const scope = { organizationId: '0b3f9a3e-0000-4000-8000-000000000001', actorId: '0b3f9a3e-0000-4000-8000-0000000000a1', role: 'admin', capabilities: new Set(['organization:manage']) } as unknown as VerifiedOrganizationScope;
const uuid = (n: number) => '11111111-1111-4111-8111-' + String(n).padStart(12, '0');
const produto = (n: number, nome: string, codigo: string, preco: number, blingId: string | null = String(9000 + n)): ProdutoDaAcao =>
  ({ id: uuid(n), blingId, nome, codigo, preco, categoriaId: null });
const catalogo = [
  produto(1, 'Rapé 15ml Nome - Cravo', 'HX-RAP-15-CRAVO', 39.9),
  produto(2, 'Rapé 15ml Nome - Cacau', 'HX-RAP-15-CACAU', 39.9),
  produto(3, 'Kuripe de bambu', 'KUR-1', 25),
];
const pedidosNfe: PedidoParaNfe[] = [
  { id: uuid(34), numero: '34', blingId: '7734', total: 150, data: '2026-12-01', nfeNumero: null },
  { id: uuid(35), numero: '35', blingId: '7735', total: 70, data: '2026-12-01', nfeNumero: '1200' },
];

function ambiente() {
  const chamadas: { rota: string; corpo: unknown }[] = [];
  let resposta: RespostaDaRota = { status: 200, corpo: { success: true } };
  const rota = (nome: string) => async (corpo: unknown) => { chamadas.push({ rota: nome, corpo }); return resposta; };
  const portas = {
    situacoesDoBling: async () => [], pedidosPorNumeros: async () => [], pedidosPorStatus: async () => [],
    statusAtual: async () => null, contatoExistente: async () => false,
    mudarSituacao: rota('status'), criarContato: rota('cliente'),
    produtosAtivos: async () => catalogo,
    obrigatoriosDoBling: async () => ({ tipo: 'P', situacao: 'A', formato: 'S', unidade: 'UN' }),
    contatos: async () => [{ id: uuid(70), nome: 'Wagner Cookies' }, { id: uuid(71), nome: 'Rafael Shuru' }, { id: uuid(72), nome: 'Rafael Souza' }],
    categorias: async () => [
      { id: uuid(80), nome: 'Rapés', vinculada: true }, { id: uuid(81), nome: 'Acessórios', vinculada: true },
      { id: uuid(82), nome: 'Rapés Premium', vinculada: true }, { id: uuid(83), nome: 'Kits', vinculada: false },
    ],
    pedidosParaNfe: async (numeros: readonly string[]) => pedidosNfe.filter(p => numeros.includes(p.numero)),
    hoje: () => '2026-12-02', novaChave: () => '22222222-2222-4222-8222-222222222222',
    salvarProduto: rota('produto'), arquivarProduto: async (id: string) => rota('arquivar')({ id }),
    emitirNfe: async (pedidoId: string, blingPedidoId: string) => rota('nfe')({ pedidoId, blingPedidoId }),
    excluirContato: async (id: string) => rota('excluir')({ id }), lancarDespesa: rota('despesa'),
    agora: () => AGORA,
  } satisfies PortasDasAcoes;
  const acoes = criarAcoesDoPainel(portas);
  return { acoes, mais: acoes.complementares, chamadas, responder: (r: RespostaDaRota) => { resposta = r; } };
}

beforeEach(() => { vi.stubEnv('ENCRYPTION_KEY', 'b'.repeat(64)); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('valores citados', () => {
  it('lê reais no formato brasileiro e no simples', () => {
    expect(valoresCitados('mude para R$ 1.250,90 ou 29,9 ou 30 ou 12.5')).toEqual([1250.9, 29.9, 30, 12.5]);
  });
});

describe('alterar preço', () => {
  it('produto inequívoco: prévia de/para e a confirmação chama a rota de produto com os obrigatórios do Bling', async () => {
    const { acoes, mais, chamadas } = ambiente();
    const r = await mais.proporPreco(scope, { acao: 'alterar_preco', produto: 'rapé de cravo', preco: 44.9 }, 'muda o preço do rapé de cravo para 44,90');
    expect(r.acao?.itens[0]).toMatchObject({ de: expect.stringContaining('39,90'), para: expect.stringContaining('44,90') });
    const feito = await acoes.confirmar(scope, r.acao!.token);
    expect(feito.resultadosAcao?.[0].estado).toBe('aplicado');
    expect(chamadas).toEqual([{ rota: 'produto', corpo: {
      id: uuid(1), blingId: '9001', nome: 'Rapé 15ml Nome - Cravo', codigo: 'HX-RAP-15-CRAVO', preco: 44.9, tipo: 'P', situacao: 'A', formato: 'S', unidade: 'UN',
    } }]);
  });

  it('parecidos: o sistema não escolhe, devolve os candidatos em botões', async () => {
    const r = await ambiente().mais.proporPreco(scope, { acao: 'alterar_preco', produto: 'rapé', preco: 44.9 }, 'muda o preço do rapé para 44,90');
    expect(r.acao).toBeUndefined();
    expect(r.sugestoes?.map(s => s.replace(/\s/gu, ' '))).toEqual(['mude o preço do HX-RAP-15-CACAU para R$ 44,90', 'mude o preço do HX-RAP-15-CRAVO para R$ 44,90']);
  });

  it('preço que não está na conversa não passa (o modelo não inventa valor)', async () => {
    const r = await ambiente().mais.proporPreco(scope, { acao: 'alterar_preco', produto: 'kuripe', preco: 99 }, 'muda o preço do kuripe');
    expect(r.acao).toBeUndefined();
    expect(r.mensagem).toContain('Qual o novo preço?');
  });
});

describe('alterar SKU e categoria', () => {
  it('SKU e categoria juntos: prévia com as duas linhas e a rota recebe o produto inteiro com os novos valores', async () => {
    const { acoes, mais, chamadas } = ambiente();
    const r = await mais.proporCadastro(scope, { acao: 'alterar_cadastro_produto', produto: 'kuripe de bambu', novoSku: 'KUR-BAMBU', novaCategoria: 'acessórios' },
      'muda o SKU do kuripe de bambu para KUR-BAMBU e a categoria para acessórios');
    expect(r.acao?.itens).toEqual([
      expect.objectContaining({ de: 'KUR-1', para: 'KUR-BAMBU' }),
      expect.objectContaining({ de: '(sem categoria)', para: 'Acessórios' }),
    ]);
    const feito = await acoes.confirmar(scope, r.acao!.token);
    expect(feito.resultadosAcao?.[0].estado).toBe('aplicado');
    expect(chamadas).toEqual([{ rota: 'produto', corpo: {
      id: uuid(3), blingId: '9003', nome: 'Kuripe de bambu', preco: 25, tipo: 'P', situacao: 'A', formato: 'S', unidade: 'UN',
      codigo: 'KUR-BAMBU', categoriaId: uuid(81),
    } }]);
  });

  it('SKU já usado por outro produto é recusado', async () => {
    const r = await ambiente().mais.proporCadastro(scope, { acao: 'alterar_cadastro_produto', produto: 'kuripe', novoSku: 'HX-RAP-15-CACAU', novaCategoria: '' },
      'muda o SKU do kuripe para HX-RAP-15-CACAU');
    expect(r.acao).toBeUndefined();
    expect(r.mensagem).toContain('já é de Rapé 15ml Nome - Cacau');
  });

  it('SKU que não está na conversa não passa (o modelo não inventa)', async () => {
    const r = await ambiente().mais.proporCadastro(scope, { acao: 'alterar_cadastro_produto', produto: 'kuripe', novoSku: 'KUR-9', novaCategoria: '' }, 'muda o SKU do kuripe');
    expect(r.acao).toBeUndefined();
    expect(r.mensagem).toContain('Diga o novo SKU ou a nova categoria');
  });

  it('nome exato da categoria vence a parecida; categoria sem vínculo com o Bling não é oferecida', async () => {
    const { mais } = ambiente();
    const exata = await mais.proporCadastro(scope, { acao: 'alterar_cadastro_produto', produto: 'kuripe', novoSku: '', novaCategoria: 'rapés' }, 'coloca o kuripe na categoria rapés');
    expect(exata.acao?.itens).toEqual([expect.objectContaining({ para: 'Rapés' })]);
    const semVinculo = await mais.proporCadastro(scope, { acao: 'alterar_cadastro_produto', produto: 'kuripe', novoSku: '', novaCategoria: 'kits' }, 'coloca o kuripe na categoria kits');
    expect(semVinculo.acao).toBeUndefined();
    expect(semVinculo.mensagem).toContain('Não encontrei a categoria');
  });
});

describe('arquivar produto', () => {
  it('prévia e execução pela rota de arquivamento; "já estava" vira ja_estava', async () => {
    const { acoes, mais, chamadas, responder } = ambiente();
    const r = await mais.proporArquivar(scope, { acao: 'arquivar_produto', produto: 'kuripe' }, 'arquiva o kuripe');
    expect(r.acao?.titulo).toBe('Arquivar Kuripe de bambu');
    responder({ status: 200, corpo: { success: true, message: 'O produto já estava arquivado.' } });
    const feito = await acoes.confirmar(scope, r.acao!.token);
    expect(chamadas).toEqual([{ rota: 'arquivar', corpo: { id: uuid(3) } }]);
    expect(feito.resultadosAcao?.[0].estado).toBe('ja_estava');
  });
});

describe('emitir NF-e', () => {
  it('pula o pedido que já tem nota e emite o outro pela rota do painel', async () => {
    const { acoes, mais, chamadas } = ambiente();
    const r = await mais.proporNfe(scope, { acao: 'emitir_nfe', numeros: ['34', '35'] }, 'emite a nota dos pedidos 34 e 35');
    expect(r.acao?.itens.map(i => i.ref)).toEqual([uuid(34)]);
    expect(r.acao?.avisos.join(' ')).toContain('já tem a NF-e 1200');
    await acoes.confirmar(scope, r.acao!.token);
    expect(chamadas).toEqual([{ rota: 'nfe', corpo: { pedidoId: uuid(34), blingPedidoId: '7734' } }]);
  });

  it('número que não está na conversa é barrado', async () => {
    const r = await ambiente().mais.proporNfe(scope, { acao: 'emitir_nfe', numeros: ['34'] }, 'emite a nota do pedido do wagner');
    expect(r.acao).toBeUndefined();
  });

  it('erro 500 da emissão é indeterminado, nunca sucesso nem recusa', async () => {
    const { acoes, mais, responder } = ambiente();
    const r = await mais.proporNfe(scope, { acao: 'emitir_nfe', numeros: ['34'] }, 'fatura o pedido 34');
    responder({ status: 500, corpo: { success: false, error: 'Falha ao emitir nota fiscal no ERP' } });
    expect((await acoes.confirmar(scope, r.acao!.token)).resultadosAcao?.[0].estado).toBe('indeterminado');
  });
});

describe('excluir contato', () => {
  it('nome inequívoco: prévia com aviso de irreversível; histórico bloqueado vira recusa explicada', async () => {
    const { acoes, mais, chamadas, responder } = ambiente();
    const r = await mais.proporExcluirContato(scope, { acao: 'excluir_contato', nome: 'Wagner' }, 'exclui o contato wagner');
    expect(r.acao?.avisos[0]).toContain('não pode ser desfeita');
    responder({ status: 409, corpo: { resultado: 'Blocked', motivo: 'possui_historico' } });
    const feito = await acoes.confirmar(scope, r.acao!.token);
    expect(chamadas).toEqual([{ rota: 'excluir', corpo: { id: uuid(70) } }]);
    expect(feito.resultadosAcao?.[0]).toMatchObject({ estado: 'recusado', detalhe: expect.stringContaining('histórico') });
  });

  it('dois parecidos: pergunta qual, nunca exclui por palpite', async () => {
    const r = await ambiente().mais.proporExcluirContato(scope, { acao: 'excluir_contato', nome: 'Rafael' }, 'apaga o rafael');
    expect(r.acao).toBeUndefined();
    expect(r.sugestoes).toEqual(['exclua o contato Rafael Shuru', 'exclua o contato Rafael Souza']);
  });
});

describe('lançar despesa', () => {
  it('descrição e valor da conversa, vencimento citado, chave de idempotência assinada e modo contábil', async () => {
    const { acoes, mais, chamadas } = ambiente();
    const r = await mais.proporDespesa(scope, { acao: 'lancar_despesa', descricao: 'frete', valor: 150, vencimento: '2026-12-10', pago: false },
      'lança uma despesa de 150 reais de frete, vence dia 10');
    expect(r.acao?.itens[0].para).toContain('10/12/2026');
    await acoes.confirmar(scope, r.acao!.token);
    expect(chamadas).toEqual([{ rota: 'despesa', corpo: {
      descricao: 'frete', valor: 150, dataVencimento: '2026-12-10', pago: false, modo: 'contabil', chaveIdempotencia: '22222222-2222-4222-8222-222222222222',
    } }]);
  });

  it('sem valor na conversa pergunta; "pago" só quando foi dito', async () => {
    const { mais } = ambiente();
    expect((await mais.proporDespesa(scope, { acao: 'lancar_despesa', descricao: 'frete', valor: 150, vencimento: '', pago: false }, 'lança uma despesa de frete')).acao).toBeUndefined();
    const r = await mais.proporDespesa(scope, { acao: 'lancar_despesa', descricao: 'aluguel', valor: 1200, vencimento: '', pago: true }, 'lança o aluguel de 1.200,00 que vence hoje');
    expect(r.acao?.itens[0].para).toContain('a pagar');
  });

  it('operação ainda em voo no Bling vira indeterminado (não lançar de novo)', async () => {
    const { acoes, mais, responder } = ambiente();
    const r = await mais.proporDespesa(scope, { acao: 'lancar_despesa', descricao: 'frete', valor: 150, vencimento: '', pago: false }, 'despesa de frete de 150');
    responder({ status: 202, corpo: { success: true, operacao: { ref: '22222222-2222-4222-8222-222222222222', estado: 'em_voo' } } });
    expect((await acoes.confirmar(scope, r.acao!.token)).resultadosAcao?.[0].estado).toBe('indeterminado');
  });
});
