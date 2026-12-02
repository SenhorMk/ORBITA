import { describe, expect, it } from 'vitest';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import { criarEdicaoDeProdutos, trocarTrecho, type PortasDeEdicao } from './editarProdutos';

const scope = { organizationId: 'org-a', actorId: 'ator-a', role: 'admin' } as VerifiedOrganizationScope;
const produto = { id: '11111111-1111-4111-8111-111111111111', blingId: '123', nome: 'Rapé A', codigo: 'RAP-1' };
const cravo15 = { id: '55555555-5555-4555-8555-555555555555', blingId: '515', nome: 'Rapé 15ml Nome:Cravo', codigo: 'HX-RAP-15-CRAVO', categoria: null };
const cravo20 = { id: '66666666-6666-4666-8666-666666666666', blingId: '520', nome: 'Rapé 20ml Nome:Cravo', codigo: 'HX-RAP-20-CRAVO', categoria: null };
const cacau = { id: '77777777-7777-4777-8777-777777777777', blingId: '530', nome: 'Rapé 15ml Nome:Cacau', codigo: 'HX-RAP-15-CACAU', categoria: null };
const catalogoBase = [{ ...produto, categoria: null }, cravo15, cravo20, cacau];
const ok = <T>(valor: T) => ({ _tag: 'ok' as const, valor });

function ambiente() {
  let proposta: Awaited<ReturnType<PortasDeEdicao['guardar']>> | undefined;
  let reivindicada = false;
  const envios: unknown[] = [];
  const resultados: unknown[] = [];
  const portas: PortasDeEdicao = {
    buscar: async () => ok([produto]),
    catalogo: async () => ok(catalogoBase),
    porIds: async (_scope, ids) => ok(catalogoBase.filter(p => ids.includes(p.id))),
    ler: async () => ok({ nome: 'Rapé A', descricao: 'Descrição anterior', estoque: 12 }),
    deposito: async () => ok({ id: 7, nome: 'Geral' }),
    guardar: async (_scope, conteudo) => {
      proposta = ok({ ...conteudo, chave: '22222222-2222-4222-8222-222222222222', expiraEm: '2026-11-24T01:05:00Z' });
      return proposta;
    },
    reivindicar: async () => {
      if (!proposta || proposta._tag !== 'ok') return ok({ estado: 'negada' });
      if (reivindicada) return ok({ estado: 'ocupada', resultados: [] });
      reivindicada = true;
      return ok({ estado: 'executar', proposta: proposta.valor });
    },
    alterar: async item => { envios.push(item); return { _tag: 'EscritaAceita' }; },
    registrar: async (_scope, _chave, resultado) => { resultados.push(resultado); return ok(null); },
    concluir: async () => ok(null),
    agora: () => Date.parse('2026-11-24T01:00:00Z'),
  };
  return { portas, envios, resultados, servico: criarEdicaoDeProdutos(portas) };
}

describe('edição pelo assistente: proposta → confirmação → resultado', () => {
  it('não confunde adicionar unidades com definir o saldo, mesmo se o modelo interpretar errado', async () => {
    const a = ambiente();
    const resposta = await a.servico.propor(scope, {
      acao: 'editar_produtos', selecao: 'um', por: 'sku', referencia: 'RAP-1', campo: 'estoque', valor: 5,
    }, 'Adicione 5 ao estoque do RAP-1');
    expect(resposta.proposta).toBeUndefined();
    expect(a.envios).toEqual([]);
  });
  it('a prévia não escreve no Bling; confirmar define o saldo absoluto e persiste o recibo', async () => {
    const a = ambiente();
    const previa = await a.servico.propor(scope, {
      acao: 'editar_produtos', selecao: 'todos', por: 'nome', referencia: 'Rapé', campo: 'estoque', valor: 5,
    }, 'Deixe todos os rapés com estoque de 5');
    expect(previa.proposta?.itens).toMatchObject([{ anterior: 12, valor: 5, campo: 'estoque' }]);
    expect(a.envios).toEqual([]);
    const resultado = await a.servico.confirmar(scope, previa.proposta!.chave);
    expect(resultado.resultados).toMatchObject([{ estado: 'aplicado', produtoId: produto.id }]);
    expect(a.envios).toHaveLength(1);
    expect(a.resultados).toHaveLength(1);
  });

  it('duas confirmações concorrentes enviam o comando apenas uma vez', async () => {
    const a = ambiente();
    const previa = await a.servico.propor(scope, {
      acao: 'editar_produtos', selecao: 'um', por: 'sku', referencia: 'RAP-1', campo: 'nome', valor: 'Rapé Novo',
    }, 'Renomeie RAP-1 para Rapé Novo');
    const respostas = await Promise.all([
      a.servico.confirmar(scope, previa.proposta!.chave), a.servico.confirmar(scope, previa.proposta!.chave),
    ]);
    expect(a.envios).toHaveLength(1);
    expect(respostas.some(r => r.mensagem.includes('já foi iniciada'))).toBe(true);
  });

  it('usuário sem gestão não prepara nem confirma uma escrita', async () => {
    const a = ambiente();
    const membro = { ...scope, role: 'member' } as VerifiedOrganizationScope;
    expect((await a.servico.propor(membro, {
      acao: 'editar_produtos', selecao: 'um', por: 'nome', referencia: 'Rapé', campo: 'estoque', valor: 5,
    }, 'Deixe o estoque do Rapé em 5')).proposta).toBeUndefined();
    await a.servico.confirmar(membro, '22222222-2222-4222-8222-222222222222');
    expect(a.envios).toEqual([]);
  });

  it('uma seleção ambígua ou maior que o limite não cria um lote parcial', async () => {
    const a = ambiente();
    const pedido = { acao: 'editar_produtos', selecao: 'um', por: 'nome', referencia: 'Rapé', campo: 'estoque', valor: 5 } as const;
    const ambiguo = await a.servico.propor(scope, pedido, 'Defina o Rapé em 5');
    expect(ambiguo.proposta).toBeUndefined();
    expect(ambiguo.escolha?.candidatos.length).toBeGreaterThan(1);
    a.portas.buscar = async () => ok(Array.from({ length: 21 }, (_, i) => ({ ...produto, id: String(i) })));
    expect((await a.servico.propor(scope, { ...pedido, selecao: 'todos' }, 'Defina todos os rapés em 5')).mensagem).toContain('mais de 20');
    expect(a.envios).toEqual([]);
  });

  it('não aceita texto ou abrangência inventados pelo modelo', async () => {
    const a = ambiente();
    expect((await a.servico.propor(scope, {
      acao: 'editar_produtos', selecao: 'todos', por: 'nome', referencia: 'Rapé', campo: 'nome', valor: 'Invenção',
    }, 'Renomeie o Rapé para Outro')).proposta).toBeUndefined();
    expect((await a.servico.propor(scope, {
      acao: 'editar_produtos', selecao: 'todos', por: 'nome', referencia: 'Rapé', campo: 'estoque', valor: 5,
    }, 'Deixe o estoque do Rapé em 5')).proposta).toBeUndefined();
  });

  it('o produto pode vir de uma pergunta anterior; o novo valor e o "todos", só da atual', async () => {
    const a = ambiente();
    const renomear = { acao: 'editar_produtos', selecao: 'um', por: 'sku', referencia: 'RAP-1', campo: 'nome', valor: 'Rapé Novo' } as const;
    expect((await a.servico.propor(scope, renomear, 'Agora renomeie ele para Rapé Novo', ['Quanto tem do RAP-1?'])).proposta).toBeDefined();
    expect((await a.servico.propor(scope, renomear, 'Agora renomeie ele', ['Renomeie RAP-1 para Rapé Novo'])).proposta).toBeUndefined();
    expect((await a.servico.propor(scope, { ...renomear, selecao: 'todos' }, 'Renomeie para Rapé Novo', ['Mostre todos os RAP-1'])).proposta).toBeUndefined();
  });

  it('o novo texto da descrição é literal, e mudança remota após prévia impede a escrita', async () => {
    const a = ambiente();
    const previa = await a.servico.propor(scope, {
      acao: 'editar_produtos', selecao: 'um', por: 'sku', referencia: 'RAP-1', campo: 'descricao', valor: 'Nova descrição.',
    }, 'Troque a descrição do RAP-1 para Nova descrição.');
    expect(previa.proposta?.itens[0]).toMatchObject({ anterior: 'Descrição anterior', valor: 'Nova descrição.' });
    a.portas.ler = async () => ok({ nome: 'Rapé A', descricao: 'Editado por outra pessoa', estoque: 12 });
    expect((await a.servico.confirmar(scope, previa.proposta!.chave)).resultados).toMatchObject([{ estado: 'alterado_apos_previa' }]);
    expect(a.envios).toEqual([]);
  });

  it('falha parcial distingue aceite, recusa e resultado desconhecido sem reenviar', async () => {
    const a = ambiente();
    a.portas.buscar = async () => ok([produto,
      { ...produto, id: '33333333-3333-4333-8333-333333333333', blingId: '124' },
      { ...produto, id: '44444444-4444-4444-8444-444444444444', blingId: '125' }]);
    const previa = await a.servico.propor(scope, {
      acao: 'editar_produtos', selecao: 'todos', por: 'nome', referencia: 'Rapé', campo: 'estoque', valor: 0,
    }, 'Defina o estoque de todos os rapés em 0');
    a.portas.alterar = async item => {
      a.envios.push(item);
      return item.blingId === '123' ? { _tag: 'EscritaAceita' }
        : item.blingId === '124' ? { _tag: 'RemotoRecusou', status: 400 }
          : { _tag: 'RemotoIndeterminado', causa: 'falha_de_rede' };
    };
    expect((await a.servico.confirmar(scope, previa.proposta!.chave)).resultados?.map(r => r.estado))
      .toEqual(['aplicado', 'recusado', 'indeterminado']);
    await a.servico.confirmar(scope, previa.proposta!.chave);
    expect(a.envios).toHaveLength(3);
  });

  it('interrompe o lote quando não consegue registrar o último envio', async () => {
    const a = ambiente();
    const previa = await a.servico.propor(scope, {
      acao: 'editar_produtos', selecao: 'um', por: 'sku', referencia: 'RAP-1', campo: 'estoque', valor: 5,
    }, 'Deixe RAP-1 com estoque de 5');
    a.portas.registrar = async () => ({ _tag: 'indisponivel' });
    expect((await a.servico.confirmar(scope, previa.proposta!.chave)).mensagem).toContain('conferência');
    await a.servico.confirmar(scope, previa.proposta!.chave);
    expect(a.envios).toHaveLength(1);
  });

  it('não escolhe entre depósitos nem usa uma seleção de depósito que mudou', async () => {
    const a = ambiente();
    const pedido = { acao: 'editar_produtos', selecao: 'um', por: 'sku', referencia: 'RAP-1', campo: 'estoque', valor: 5 } as const;
    const previa = await a.servico.propor(scope, pedido, 'Deixe RAP-1 com estoque de 5');
    a.portas.deposito = async () => ok(null);
    expect((await a.servico.confirmar(scope, previa.proposta!.chave)).resultados).toMatchObject([{ estado: 'nao_enviado' }]);
    expect((await a.servico.propor(scope, pedido, 'Deixe RAP-1 com estoque de 5')).proposta).toBeUndefined();
    expect(a.envios).toEqual([]);
  });

  it("referência por nome com um produto inequívoco vai direto para a prévia (ranking)", async () => {
    const a = ambiente();
    const previa = await a.servico.propor(scope, {
      acao: 'editar_produtos', selecao: 'um', por: 'nome', referencia: 'rapé de cacau', campo: 'estoque', valor: 5,
    }, 'Defina o estoque do rapé de cacau para 5');
    expect(previa.proposta?.itens).toMatchObject([{ produtoId: cacau.id, valor: 5 }]);
    expect(a.envios).toEqual([]);
  });

  it("referência ambígua devolve os candidatos para escolher, sem proposta nem escrita", async () => {
    const a = ambiente();
    const pedido = { acao: 'editar_produtos', selecao: 'um', por: 'nome', referencia: 'rape de cravo', campo: 'estoque', valor: 5 } as const;
    const resposta = await a.servico.propor(scope, pedido, 'consegue definir o estoque do rape de cravo para 5');
    expect(resposta.proposta).toBeUndefined();
    expect(resposta.escolha).toMatchObject({ pedido, total: 2, candidatos: [{ produtoId: cravo15.id }, { produtoId: cravo20.id }] });
    expect(resposta.mensagem).toContain('Marque qual (ou quais)');
    expect(a.envios).toEqual([]);
  });

  it("SKU inexistente cai no ranking (SKU parcial encontra o produto)", async () => {
    const a = ambiente();
    a.portas.buscar = async () => ok([]);
    const previa = await a.servico.propor(scope, {
      acao: 'editar_produtos', selecao: 'um', por: 'sku', referencia: 'RAP-15-CACAU', campo: 'estoque', valor: 3,
    }, 'Defina o estoque do RAP-15-CACAU para 3');
    expect(previa.proposta?.itens).toMatchObject([{ produtoId: cacau.id }]);
  });

  it("nada parecido orienta a tentar o SKU", async () => {
    const a = ambiente();
    const resposta = await a.servico.propor(scope, {
      acao: 'editar_produtos', selecao: 'um', por: 'nome', referencia: 'bicicleta', campo: 'estoque', valor: 1,
    }, 'Defina o estoque da bicicleta para 1');
    expect(resposta.mensagem).toContain('Não encontrei produtos parecidos');
    expect(resposta.escolha).toBeUndefined();
  });

  it("escolhidos (um ou vários) viram uma única prévia; nada vai ao Bling antes de confirmar", async () => {
    const a = ambiente();
    const pedido = { acao: 'editar_produtos', selecao: 'um', por: 'nome', referencia: 'rape de cravo', campo: 'estoque', valor: 5 } as const;
    const previa = await a.servico.proporEscolhidos(scope, pedido, [cravo15.id, cravo20.id]);
    expect(previa.proposta?.itens.map(i => i.produtoId)).toEqual([cravo15.id, cravo20.id]);
    expect(a.envios).toEqual([]);
    const resultado = await a.servico.confirmar(scope, previa.proposta!.chave);
    expect(resultado.resultados?.map(r => r.estado)).toEqual(['aplicado', 'aplicado']);
  });

  it("escolha inválida, repetida, de outra organização ou sem gestão não gera prévia", async () => {
    const a = ambiente();
    const pedido = { acao: 'editar_produtos', selecao: 'um', por: 'nome', referencia: 'rape', campo: 'estoque', valor: 5 } as const;
    expect((await a.servico.proporEscolhidos(scope, pedido, [])).proposta).toBeUndefined();
    expect((await a.servico.proporEscolhidos(scope, pedido, [cravo15.id, cravo15.id])).proposta).toBeUndefined();
    const fora = await a.servico.proporEscolhidos(scope, pedido, [cravo15.id, '99999999-9999-4999-8999-999999999999']);
    expect(fora.proposta).toBeUndefined();
    expect(fora.mensagem).toContain('não está mais ativo');
    const membro = { ...scope, role: 'member' } as VerifiedOrganizationScope;
    expect((await a.servico.proporEscolhidos(membro, pedido, [cravo15.id])).proposta).toBeUndefined();
    expect(a.envios).toEqual([]);
  });
});

describe('trocar um trecho do nome em vários produtos', () => {
  const pedir = (procurar: string, substituir: string, filtro = '') => ({ acao: 'trocar_trecho_nome' as const, procurar, substituir, filtro });
  function comNomesDoBling(a: ReturnType<typeof ambiente>) {
    const nomes = new Map(catalogoBase.map(p => [p.blingId, p.nome]));
    a.portas.ler = async id => ok({ nome: nomes.get(id) ?? '', descricao: '', estoque: null });
    return a;
  }

  it('calcula cada nome novo a partir do nome do Bling, sem espaço duplicado, e só escreve ao confirmar', async () => {
    const a = comNomesDoBling(ambiente());
    const previa = await a.servico.proporTrocaNoNome(scope, pedir(':', ' - '),
      'altere em todos os produtos que tenham ":" (dois pontos) para um "-" (traço) e com espaço entre eles');
    expect(previa.proposta?.itens.map(i => [i.anterior, i.valor])).toEqual([
      ['Rapé 15ml Nome:Cacau', 'Rapé 15ml Nome - Cacau'],
      ['Rapé 15ml Nome:Cravo', 'Rapé 15ml Nome - Cravo'],
      ['Rapé 20ml Nome:Cravo', 'Rapé 20ml Nome - Cravo'],
    ]);
    expect(a.envios).toEqual([]);
    const r = await a.servico.confirmar(scope, previa.proposta!.chave);
    expect(r.resultados?.every(x => x.estado === 'aplicado')).toBe(true);
    expect(a.envios).toHaveLength(3);
  });

  it('filtra por parte do nome e recusa trecho que não está na frase', async () => {
    const a = comNomesDoBling(ambiente());
    const cravo = await a.servico.proporTrocaNoNome(scope, pedir(':', ' - ', 'cravo'), 'troque ":" por " - " nos rapés de cravo');
    expect(cravo.proposta?.itens).toHaveLength(2);
    const inventado = await a.servico.proporTrocaNoNome(scope, pedir(';', ' - '), 'troque ":" por " - " em todos');
    expect(inventado.proposta).toBeUndefined();
  });

  it('não aceita substituto com palavras que a pessoa não escreveu', async () => {
    const a = comNomesDoBling(ambiente());
    const resposta = await a.servico.proporTrocaNoNome(scope, pedir(':', ' Sabor '), 'troque ":" por traço em todos');
    expect(resposta.proposta).toBeUndefined();
  });

  it('trocarTrecho arruma espaços', () => {
    expect(trocarTrecho('A: B:C', ':', ' - ')).toBe('A - B - C');
  });
});
