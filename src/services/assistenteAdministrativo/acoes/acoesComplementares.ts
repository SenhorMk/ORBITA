import { escopoTemCapacidade, type VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import type { RespostaAssistente } from '../contratoAssistenteOrbita';
import { decidirProduto, normalizarTexto, palavras, ranquearProdutos } from '../rankingDeProdutos';
import type {
  ConteudoAcao, IntencaoAlterarCadastro, IntencaoAlterarPreco, IntencaoArquivarProduto, IntencaoEmitirNfe, IntencaoExcluirContato,
  IntencaoLancarDespesa, PropostaAcao, ResultadoAcao,
} from './contratoAcoes';
import { estadoDaRota, type RespostaDaRota } from './respostaDaRota';

/** Produto ativo da organização, com o que a rota de produto precisa para um PATCH só de preço. */
export type ProdutoDaAcao = {
  id: string; blingId: string | null; nome: string; codigo: string | null; preco: number; categoriaId: string | null;
};
export type ObrigatoriosDoBling = { tipo: string; situacao: string; formato: string; unidade: string };
export type PedidoParaNfe = { id: string; numero: string; blingId: string | null; total: number | null; data: string | null; nfeNumero: string | null };

/** Leituras escopadas e as rotas do painel destas ações. `null` = indisponível. */
export interface PortasComplementares {
  produtosAtivos(): Promise<readonly ProdutoDaAcao[] | null>;
  /** Campos que o Bling exige no PATCH, lidos dele (como o formulário do painel faz). */
  obrigatoriosDoBling(blingId: string): Promise<ObrigatoriosDoBling | null>;
  contatos(): Promise<readonly { id: string; nome: string }[] | null>;
  /** Categorias da organização; `vinculada` = tem id do Bling (a rota de produto só aceita essas). */
  categorias(): Promise<readonly { id: string; nome: string; vinculada: boolean }[] | null>;
  pedidosParaNfe(numeros: readonly string[]): Promise<readonly PedidoParaNfe[] | null>;
  /** `AAAA-MM-DD` em São Paulo. */
  hoje(): string;
  novaChave(): string;
  /** `POST /api/produtos/update` */
  salvarProduto(corpo: Record<string, unknown>): Promise<RespostaDaRota>;
  /** `POST /api/produtos/arquivar` */
  arquivarProduto(produtoId: string): Promise<RespostaDaRota>;
  /** `POST /api/nfe` */
  emitirNfe(pedidoId: string, blingPedidoId: string): Promise<RespostaDaRota>;
  /** `POST /api/clientes/delete` */
  excluirContato(clienteId: string): Promise<RespostaDaRota>;
  /** `POST /api/financeiro` (modo contábil, idempotente pela chave) */
  lancarDespesa(corpo: Record<string, unknown>): Promise<RespostaDaRota>;
  agora(): number;
}

type Assinar = (scope: VerifiedOrganizationScope, conteudo: ConteudoAcao, dados: Omit<PropostaAcao, 'token' | 'expiraEm' | 'tipo'>) => RespostaAssistente;
type Complementar = Exclude<ConteudoAcao, { tipo: 'criar_contato' | 'mudar_situacao_pedidos' }>;

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const negada: RespostaAssistente = { mensagem: 'Esta ação exige permissão de gestão na organização ativa.' };
const indisponivel: RespostaAssistente = { mensagem: 'Não consegui preparar a ação agora. Nada foi alterado.' };

/** Valores em reais escritos na conversa ("29,90", "R$ 1.250,00", "30"). */
export function valoresCitados(texto: string): number[] {
  return (texto.match(/\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?/gu) ?? []).map(v => {
    const brasileiro = v.includes(',') || /\.\d{3}$/u.test(v);
    return Number(brasileiro ? v.replace(/\./gu, '').replace(',', '.') : v);
  });
}
const citado = (valor: number, texto: string) => valoresCitados(texto).some(v => Math.abs(v - valor) < 0.005);
/** Ao menos uma palavra significativa da referência aparece na conversa (ou nos dados verificados). */
const referenciaCitada = (ref: string, conversa: string) => {
  const ditas = new Set(palavras(conversa));
  return palavras(ref).some(p => ditas.has(p));
};
/**
 * Só os candidatos perto do melhor viram botões: palavras comuns ("rapé 15ml
 * sabores variados") dão pontuação média a quase todo o catálogo, e o que
 * diferencia ("cacau") é que separa os bons dos demais.
 */
const proximosDoMelhor = <T extends { pontuacao: number }>(candidatos: readonly T[]) =>
  candidatos.filter(c => c.pontuacao >= 0.85 * candidatos[0].pontuacao);
const dataBr = (iso: string) => iso.split('-').reverse().join('/');

/**
 * As ações que faltavam no assistente: o modelo só interpreta; o servidor acha
 * o registro pelo ranking (sem escolher entre parecidos), monta e assina a
 * prévia, e a confirmação chama a rota do painel.
 */
export class AcoesComplementares {
  constructor(private readonly portas: PortasComplementares, private readonly assinar: Assinar) {}

  /** Um produto inequívoco pelo ranking, ou a pergunta com os candidatos em botões. */
  private async produtoPorReferencia(ref: string, conversa: string, comando: (nome: string) => string): Promise<ProdutoDaAcao | RespostaAssistente> {
    if (!ref.trim() || !referenciaCitada(ref, conversa)) return { mensagem: 'Qual produto? Diga o nome ou o SKU.' };
    const catalogo = await this.portas.produtosAtivos();
    if (!catalogo) return indisponivel;
    const decisao = decidirProduto(ranquearProdutos(ref, catalogo));
    if (decisao.tipo === 'nenhum') return { mensagem: 'Não encontrei um produto ativo parecido com "' + ref + '". Confira o nome ou o SKU.' };
    if (decisao.tipo === 'escolher') {
      const proximos = proximosDoMelhor(decisao.candidatos);
      return {
        mensagem: (proximos.length === 1 ? 'Você quis dizer este produto?' : 'Encontrei ' + proximos.length + ' produtos parecidos com "' + ref + '". Qual deles?'),
        sugestoes: proximos.map(c => comando(c.produto.codigo || c.produto.nome)),
      };
    }
    return decisao.candidato.produto;
  }

  async proporPreco(scope: VerifiedOrganizationScope, intencao: IntencaoAlterarPreco, pergunta: string, anteriores: readonly string[] = []): Promise<RespostaAssistente> {
    if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
    const conversa = [...anteriores, pergunta].join('\n');
    const precoDito = citado(intencao.preco, conversa);
    const achado = await this.produtoPorReferencia(intencao.produto, conversa,
      nome => 'mude o preço do ' + nome + (precoDito ? ' para ' + brl.format(intencao.preco) : ''));
    if ('mensagem' in achado) return achado;
    if (!precoDito) return { mensagem: achado.nome + ' custa ' + brl.format(achado.preco) + '. Qual o novo preço?' };
    if (Math.abs(achado.preco - intencao.preco) < 0.005) return { mensagem: achado.nome + ' já custa ' + brl.format(achado.preco) + '. Nada a fazer.' };
    if (!achado.blingId) return { mensagem: 'Esse produto ainda não está vinculado ao Bling. Mude o preço pelo painel de produtos.' };
    const obrigatorios = await this.portas.obrigatoriosDoBling(achado.blingId);
    if (!obrigatorios) return { mensagem: 'Não consegui ler o cadastro desse produto no Bling agora. Nada foi alterado.' };
    const avisos = ['O novo preço vai para o Bling e para o ORBITA. Estoque, nome e categoria não mudam.'];
    if (intencao.preco === 0) avisos.unshift('Preço zero: o produto ficará de graça.');
    if (achado.preco > 0 && Math.abs(intencao.preco - achado.preco) / achado.preco > 0.5) avisos.unshift('Mudança de mais de 50% no preço. Confira o valor.');
    return this.assinar(scope, {
      tipo: 'alterar_preco', preco: intencao.preco,
      produto: {
        produtoId: achado.id, blingId: achado.blingId, rotulo: achado.nome, precoAnterior: achado.preco,
        nome: achado.nome, codigo: achado.codigo, categoriaId: achado.categoriaId, obrigatorios,
      },
    }, {
      titulo: 'Mudar o preço de ' + achado.nome,
      itens: [{ ref: achado.id, rotulo: achado.nome + (achado.codigo ? ' · ' + achado.codigo : ''), de: brl.format(achado.preco), para: brl.format(intencao.preco) }],
      avisos,
    });
  }

  /** Prévia de SKU e/ou categoria; o resto do cadastro vai como está (a rota do painel recebe o produto inteiro). */
  async proporCadastro(scope: VerifiedOrganizationScope, intencao: IntencaoAlterarCadastro, pergunta: string, anteriores: readonly string[] = []): Promise<RespostaAssistente> {
    if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
    const conversa = [...anteriores, pergunta].join('\n');
    const sku = intencao.novoSku.trim();
    const skuDito = sku.length > 0 && conversa.toLocaleLowerCase('pt-BR').includes(sku.toLocaleLowerCase('pt-BR'));
    const nomeCategoria = intencao.novaCategoria.trim();
    const categoriaDita = nomeCategoria.length > 0 && referenciaCitada(nomeCategoria, conversa);
    const pedido = [skuDito && 'o SKU para ' + sku, categoriaDita && 'a categoria para ' + nomeCategoria].filter(Boolean).join(' e ');
    const achado = await this.produtoPorReferencia(intencao.produto, conversa, nome => 'mude ' + (pedido || 'o SKU') + ' do produto ' + nome);
    if ('mensagem' in achado) return achado;
    if (!skuDito && !categoriaDita) return { mensagem: 'O que muda em ' + achado.nome + '? Diga o novo SKU ou a nova categoria.' };
    if (!achado.blingId) return { mensagem: 'Esse produto ainda não está vinculado ao Bling. Mude pelo painel de produtos.' };
    const codigo = skuDito && sku !== achado.codigo ? sku : null;
    if (codigo) {
      const catalogo = await this.portas.produtosAtivos();
      if (!catalogo) return indisponivel;
      const dono = catalogo.find(p => p.id !== achado.id && p.codigo?.toLocaleLowerCase('pt-BR') === codigo.toLocaleLowerCase('pt-BR'));
      if (dono) return { mensagem: 'O SKU ' + codigo + ' já é de ' + dono.nome + '. Escolha outro SKU.' };
    }
    const categoria = categoriaDita ? await this.categoriaPorNome(nomeCategoria, achado.nome, skuDito ? sku : '') : null;
    if (categoria && 'mensagem' in categoria) return categoria;
    const novaCategoria = categoria && categoria.id !== achado.categoriaId ? categoria : null;
    if (!codigo && !novaCategoria) return { mensagem: achado.nome + ' já está com ' + (skuDito ? 'esse SKU' : '') + (skuDito && categoriaDita ? ' e ' : '') + (categoriaDita ? 'essa categoria' : '') + '. Nada a fazer.' };
    const obrigatorios = await this.portas.obrigatoriosDoBling(achado.blingId);
    if (!obrigatorios) return { mensagem: 'Não consegui ler o cadastro desse produto no Bling agora. Nada foi alterado.' };
    const nomes = new Map((await this.portas.categorias() ?? []).map(c => [c.id, c.nome]));
    const itens = [
      ...(codigo ? [{ ref: achado.id, rotulo: achado.nome + ' · SKU', de: achado.codigo ?? '(sem SKU)', para: codigo }] : []),
      ...(novaCategoria ? [{ ref: achado.id + ':c', rotulo: achado.nome + ' · categoria', de: (achado.categoriaId && nomes.get(achado.categoriaId)) || '(sem categoria)', para: novaCategoria.nome }] : []),
    ];
    return this.assinar(scope, {
      tipo: 'alterar_cadastro_produto', codigo, categoria: novaCategoria,
      produto: {
        produtoId: achado.id, blingId: achado.blingId, rotulo: achado.nome, nome: achado.nome, preco: achado.preco,
        codigo: achado.codigo, categoriaId: achado.categoriaId, obrigatorios,
      },
    }, {
      titulo: 'Mudar ' + [codigo && 'o SKU', novaCategoria && 'a categoria'].filter(Boolean).join(' e ') + ' de ' + achado.nome,
      itens,
      avisos: [
        'Vai para o Bling e para o ORBITA. Nome, preço e estoque não mudam.',
        ...(codigo && achado.codigo ? ['Integrações que procuram o produto pelo SKU antigo (' + achado.codigo + ') deixam de achá-lo.'] : []),
      ],
    });
  }

  /** Uma categoria vinculada ao Bling, inequívoca pelo ranking, ou a pergunta com as parecidas. */
  private async categoriaPorNome(nome: string, produto: string, sku: string): Promise<{ id: string; nome: string } | RespostaAssistente> {
    const lidas = await this.portas.categorias();
    if (!lidas) return indisponivel;
    const vinculadas = lidas.filter(c => c.vinculada);
    const decisao = decidirProduto(ranquearProdutos(nome, vinculadas.map(c => ({ id: c.id, nome: c.nome, codigo: null }))));
    if (decisao.tipo === 'nenhum') return {
      mensagem: 'Não encontrei a categoria "' + nome + '" ligada ao Bling.' + (vinculadas.length ? ' Categorias: ' + vinculadas.slice(0, 12).map(c => c.nome).join(', ') + '.' : ' Sincronize as categorias no painel.'),
    };
    if (decisao.tipo === 'escolher') return {
      mensagem: 'Qual categoria?',
      sugestoes: proximosDoMelhor(decisao.candidatos).map(c => 'mude ' + (sku ? 'o SKU para ' + sku + ' e ' : '') + 'a categoria do produto ' + produto + ' para ' + c.produto.nome),
    };
    return { id: decisao.candidato.produto.id, nome: decisao.candidato.produto.nome };
  }

  async proporArquivar(scope: VerifiedOrganizationScope, intencao: IntencaoArquivarProduto, pergunta: string, anteriores: readonly string[] = []): Promise<RespostaAssistente> {
    if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
    const achado = await this.produtoPorReferencia(intencao.produto, [...anteriores, pergunta].join('\n'), nome => 'arquive o produto ' + nome);
    if ('mensagem' in achado) return achado;
    return this.assinar(scope, { tipo: 'arquivar_produto', produto: { produtoId: achado.id, rotulo: achado.nome } }, {
      titulo: 'Arquivar ' + achado.nome,
      itens: [{ ref: achado.id, rotulo: achado.nome + (achado.codigo ? ' · ' + achado.codigo : ''), de: 'Ativo', para: 'Arquivado' }],
      avisos: ['O produto sai da venda no Bling e some do catálogo ativo do ORBITA. Para voltar, reative pelo painel.'],
    });
  }

  async proporNfe(scope: VerifiedOrganizationScope, intencao: IntencaoEmitirNfe, pergunta: string, anteriores: readonly string[] = []): Promise<RespostaAssistente> {
    if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
    const conversa = [...anteriores, pergunta].join('\n');
    const numeros = [...new Set(intencao.numeros)];
    const citados: readonly string[] = conversa.match(/\d+/gu) ?? [];
    if (!numeros.length || numeros.some(n => !citados.includes(n))) return { mensagem: 'De qual pedido? Diga o número (por exemplo, "emita a nota do pedido 34").' };
    const pedidos = await this.portas.pedidosParaNfe(numeros);
    if (!pedidos) return indisponivel;
    const achados = new Set(pedidos.map(p => p.numero));
    const faltam = numeros.filter(n => !achados.has(n));
    if (faltam.length) return { mensagem: 'Não encontrei ' + (faltam.length === 1 ? 'o pedido ' : 'os pedidos ') + faltam.join(', ') + ' nesta organização.' };
    if (pedidos.length !== numeros.length) return { mensagem: 'Há números repetidos entre pedidos diferentes. Emita essas notas pelo painel de vendas.' };
    const comNota = pedidos.filter(p => p.nfeNumero);
    const semBling = pedidos.filter(p => !p.nfeNumero && !p.blingId);
    const aEmitir = pedidos.filter(p => !p.nfeNumero && p.blingId);
    const avisos = [
      ...comNota.map(p => 'O pedido ' + p.numero + ' já tem a NF-e ' + p.nfeNumero + ' e ficou de fora.'),
      ...semBling.map(p => 'O pedido ' + p.numero + ' não está no Bling e ficou de fora.'),
    ];
    if (!aEmitir.length) return { mensagem: avisos.join(' ') || 'Nada a emitir.' };
    avisos.unshift('A NF-e é emitida no Bling com os dados fiscais do pedido. Cancelar depois exige o painel do Bling.');
    const rotulo = (p: PedidoParaNfe) => ['Pedido ' + p.numero, p.data ? dataBr(p.data.slice(0, 10)) : '', p.total !== null ? brl.format(p.total) : ''].filter(Boolean).join(' · ');
    return this.assinar(scope, {
      tipo: 'emitir_nfe', pedidos: aEmitir.map(p => ({ pedidoId: p.id, blingId: p.blingId!, rotulo: rotulo(p) })),
    }, {
      titulo: 'Emitir NF-e ' + (aEmitir.length === 1 ? 'do pedido ' + aEmitir[0].numero : 'de ' + aEmitir.length + ' pedidos'),
      itens: aEmitir.map(p => ({ ref: p.id, rotulo: rotulo(p), para: 'NF-e' })),
      avisos: avisos.slice(0, 5),
    });
  }

  async proporExcluirContato(scope: VerifiedOrganizationScope, intencao: IntencaoExcluirContato, pergunta: string, anteriores: readonly string[] = []): Promise<RespostaAssistente> {
    if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
    const conversa = [...anteriores, pergunta].join('\n');
    if (!intencao.nome.trim() || !referenciaCitada(intencao.nome, conversa)) return { mensagem: 'Qual contato? Diga o nome.' };
    const contatos = await this.portas.contatos();
    if (!contatos) return indisponivel;
    const decisao = decidirProduto(ranquearProdutos(intencao.nome, contatos.map(c => ({ ...c, codigo: null }))));
    if (decisao.tipo === 'nenhum') return { mensagem: 'Não encontrei um contato parecido com "' + intencao.nome + '".' };
    // Exclusão não se desfaz: só com o nome inteiro coberto e sem empate; senão a pessoa escolhe.
    if (decisao.tipo === 'escolher') return {
      mensagem: 'Encontrei contatos parecidos. Qual deve ser excluído?',
      sugestoes: proximosDoMelhor(decisao.candidatos).map(c => 'exclua o contato ' + c.produto.nome),
    };
    const contato = decisao.candidato.produto;
    return this.assinar(scope, { tipo: 'excluir_contato', contato: { clienteId: contato.id, rotulo: contato.nome } }, {
      titulo: 'Excluir o contato ' + contato.nome,
      itens: [{ ref: contato.id, rotulo: contato.nome, para: 'Excluído' }],
      avisos: [
        'A exclusão não pode ser desfeita: o contato sai do ORBITA e do Bling.',
        'Contatos com pedidos ou histórico são preservados: nesse caso o ORBITA recusa e nada é apagado.',
      ],
    });
  }

  async proporDespesa(scope: VerifiedOrganizationScope, intencao: IntencaoLancarDespesa, pergunta: string, anteriores: readonly string[] = []): Promise<RespostaAssistente> {
    if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
    const conversa = [...anteriores, pergunta].join('\n');
    const literal = normalizarTexto(conversa);
    const descricao = intencao.descricao.trim();
    const descricaoDita = descricao.length > 0 && palavras(descricao).every(p => new Set(palavras(conversa)).has(p));
    const valorDito = intencao.valor > 0 && citado(intencao.valor, conversa);
    if (!descricaoDita || !valorDito) return {
      mensagem: 'Para lançar a despesa preciso ' + [!descricaoDita && 'da descrição', !valorDito && 'do valor'].filter(Boolean).join(' e ') + '. Ex.: "lance uma despesa de R$ 150 de frete, vence dia 10".',
    };
    const hoje = this.portas.hoje();
    let vencimento = hoje;
    if (intencao.vencimento && intencao.vencimento !== hoje) {
      const valida = /^\d{4}-\d{2}-\d{2}$/u.test(intencao.vencimento) && !Number.isNaN(Date.parse(intencao.vencimento + 'T12:00:00Z'));
      const dia = String(Number(intencao.vencimento.slice(8, 10)));
      const dita = (conversa.match(/\d+/gu) ?? []).some(n => String(Number(n)) === dia) || /\bamanha\b/u.test(literal);
      if (!valida || !dita) return { mensagem: 'Qual o vencimento da despesa? Ex.: "vence dia 10/12" ou "vence hoje".' };
      vencimento = intencao.vencimento;
    }
    const atual = normalizarTexto(pergunta);
    const pago = intencao.pago && /\b(?:paga|pago|paguei|quitad[ao])\b/u.test(literal) && !/\ba pagar\b|\bnao (?:foi )?pag/u.test(atual);
    return this.assinar(scope, {
      tipo: 'lancar_despesa', descricao, valor: intencao.valor, dataVencimento: vencimento, pago, chave: this.portas.novaChave(),
    }, {
      titulo: 'Lançar despesa de ' + brl.format(intencao.valor),
      itens: [{ ref: 'despesa', rotulo: descricao, para: brl.format(intencao.valor) + ' · vence ' + dataBr(vencimento) + (pago ? ' · paga' : ' · a pagar') }],
      avisos: ['Cria a conta a pagar no Bling (fornecedor e categoria padrão). Confirmar duas vezes não lança em dobro.'],
    });
  }

  /** Executa a parte assinada pelas rotas do painel. */
  async executar(conteudo: Complementar, fim: number): Promise<ResultadoAcao[]> {
    switch (conteudo.tipo) {
      case 'alterar_preco': {
        const p = conteudo.produto;
        const resposta = await this.portas.salvarProduto({
          id: p.produtoId, blingId: p.blingId, nome: p.nome, preco: conteudo.preco, ...p.obrigatorios,
          ...(p.codigo ? { codigo: p.codigo } : {}), ...(p.categoriaId ? { categoriaId: p.categoriaId } : {}),
        });
        return [{ ref: p.produtoId, rotulo: p.rotulo, ...estadoDaRota(resposta) }];
      }
      case 'alterar_cadastro_produto': {
        const p = conteudo.produto;
        const codigo = conteudo.codigo ?? p.codigo;
        const categoriaId = conteudo.categoria?.id ?? p.categoriaId;
        const resposta = await this.portas.salvarProduto({
          id: p.produtoId, blingId: p.blingId, nome: p.nome, preco: p.preco, ...p.obrigatorios,
          ...(codigo ? { codigo } : {}), ...(categoriaId ? { categoriaId } : {}),
        });
        return [{ ref: p.produtoId, rotulo: p.rotulo, ...estadoDaRota(resposta) }];
      }
      case 'arquivar_produto': {
        const resposta = await this.portas.arquivarProduto(conteudo.produto.produtoId);
        const jaEstava = typeof resposta.corpo?.message === 'string' && /já estava/u.test(resposta.corpo.message);
        return [{ ref: conteudo.produto.produtoId, rotulo: conteudo.produto.rotulo, ...(jaEstava ? { estado: 'ja_estava' as const } : estadoDaRota(resposta)) }];
      }
      case 'emitir_nfe': {
        const resultados: ResultadoAcao[] = [];
        for (const pedido of conteudo.pedidos) {
          if (this.portas.agora() >= fim) { resultados.push({ ref: pedido.pedidoId, rotulo: pedido.rotulo, estado: 'nao_enviado', detalhe: 'Tempo esgotado; peça de novo para os restantes.' }); continue; }
          const resposta = await this.portas.emitirNfe(pedido.pedidoId, pedido.blingId);
          const erro = typeof resposta.corpo?.error === 'string' ? resposta.corpo.error : '';
          resultados.push({ ref: pedido.pedidoId, rotulo: pedido.rotulo, ...(/já possui/u.test(erro) ? { estado: 'ja_estava' as const, detalhe: erro.slice(0, 300) } : estadoDaRota(resposta)) });
        }
        return resultados;
      }
      case 'excluir_contato': {
        const resposta = await this.portas.excluirContato(conteudo.contato.clienteId);
        return [{ ref: conteudo.contato.clienteId, rotulo: conteudo.contato.rotulo, ...estadoDaExclusao(resposta) }];
      }
      case 'lancar_despesa': {
        const resposta = await this.portas.lancarDespesa({
          descricao: conteudo.descricao, valor: conteudo.valor, dataVencimento: conteudo.dataVencimento,
          pago: conteudo.pago, modo: 'contabil', chaveIdempotencia: conteudo.chave,
        });
        const operacao = resposta.corpo?.operacao as { estado?: unknown } | undefined;
        const naoConfirmada = operacao?.estado === 'em_voo' || operacao?.estado === 'indeterminada';
        return [{ ref: 'despesa', rotulo: conteudo.descricao, ...(naoConfirmada
          ? { estado: 'indeterminado' as const, detalhe: 'O Bling ainda não confirmou. Confira em Financeiro antes de lançar de novo.' }
          : estadoDaRota(resposta)) }];
      }
    }
  }
}

/** A rota de exclusão responde com `resultado` (contrato da correção operacional), não só com o status. */
function estadoDaExclusao(resposta: RespostaDaRota): Pick<ResultadoAcao, 'estado' | 'detalhe'> {
  switch (resposta.corpo?.resultado) {
    case 'Deleted': return { estado: 'aplicado' };
    case 'AlreadyTerminal': return { estado: 'ja_estava' };
    case 'NotFound': return { estado: 'nao_enviado', detalhe: 'Contato não encontrado.' };
    case 'Blocked': return { estado: 'recusado', detalhe: 'O contato tem pedidos ou histórico, então o ORBITA preserva o cadastro.' };
    case 'ProviderRefused': return { estado: 'recusado', detalhe: 'O Bling recusou a exclusão. Nada foi apagado no ORBITA.' };
    case 'ReconcileRequired': return { estado: 'indeterminado', detalhe: 'O Bling não confirmou. Confira o contato no Bling antes de repetir.' };
    default: return estadoDaRota(resposta);
  }
}
