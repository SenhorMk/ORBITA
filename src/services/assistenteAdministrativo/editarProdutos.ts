import { escopoTemCapacidade, type VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import type { EscritaRemota } from '@/lib/integrations/bling/operacaoRemotaContract';
import {
  pedidoEdicao, type ItemEdicao, type PedidoEdicao, type PropostaEdicao,
  type RespostaEdicao, type ResultadoEdicao,
} from './edicaoDeProdutosContract';
import { decidirProduto, ranquearProdutos } from './rankingDeProdutos';
import type { IntencaoTrocarNoNome } from './acoes/contratoAcoes';

/** Falhas esperadas das portas são valores; nenhuma mensagem externa chega ao painel. */
export type Disponivel<T> = { readonly _tag: 'ok'; readonly valor: T } | { readonly _tag: 'indisponivel' };
/** Produto encontrado no catálogo escopado; a referência do modelo não é um ID autorizado. */
export type ProdutoParaEdicao = { id: string; blingId: string; nome: string; codigo: string | null };
/** Produto ativo do catálogo escopado, com a categoria para o ranking. */
export type ProdutoDoCatalogo = ProdutoParaEdicao & { categoria: string | null };
/** Campo atual lido e parseado no Bling. */
export type DadosProdutoEdicao = { nome: string; descricao: string; estoque: number | null };
type Conteudo = Pick<PropostaEdicao, 'itens' | 'deposito'>;
/** Reivindicação durável: apenas executar permite enviar comandos ao ERP. */
export type ReivindicacaoEdicao =
  | { estado: 'negada' }
  | { estado: 'ocupada' | 'concluida'; resultados: ResultadoEdicao[] }
  | { estado: 'executar'; proposta: PropostaEdicao };

/** Fronteiras externas da operação administrativa, inclusive relógio e persistência. */
export interface PortasDeEdicao {
  buscar(scope: VerifiedOrganizationScope, pedido: PedidoEdicao): Promise<Disponivel<ProdutoParaEdicao[]>>;
  /** Catálogo ativo da organização (até 1000), base do ranking de um produto. */
  catalogo(scope: VerifiedOrganizationScope): Promise<Disponivel<ProdutoDoCatalogo[]>>;
  /** Produtos ativos da organização com estes IDs (os ausentes não voltam). */
  porIds(scope: VerifiedOrganizationScope, ids: readonly string[]): Promise<Disponivel<ProdutoParaEdicao[]>>;
  ler(id: string, campo: ItemEdicao['campo']): Promise<Disponivel<DadosProdutoEdicao>>;
  deposito(): Promise<Disponivel<NonNullable<PropostaEdicao['deposito']> | null>>;
  guardar(scope: VerifiedOrganizationScope, conteudo: Conteudo): Promise<Disponivel<PropostaEdicao>>;
  reivindicar(scope: VerifiedOrganizationScope, chave: string): Promise<Disponivel<ReivindicacaoEdicao>>;
  alterar(item: ItemEdicao, deposito: PropostaEdicao['deposito']): Promise<EscritaRemota>;
  registrar(scope: VerifiedOrganizationScope, chave: string, resultado: ResultadoEdicao): Promise<Disponivel<null>>;
  concluir(scope: VerifiedOrganizationScope, chave: string): Promise<Disponivel<null>>;
  agora(): number;
}

function normalizar(texto: string) {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR');
}

/** Troca todas as ocorrências e arruma espaços repetidos ("Nome: X" → "Nome - X", nunca "Nome -  X"). */
export function trocarTrecho(nome: string, procurar: string, substituir: string): string {
  return nome.split(procurar).join(substituir).replace(/\s{2,}/gu, ' ').trim();
}

const indisponivel: RespostaEdicao = { mensagem: 'Não foi possível preparar a alteração. Nenhum comando foi enviado ao Bling.' };
const negada: RespostaEdicao = { mensagem: 'A alteração exige permissão de gestão na organização ativa.' };

class EdicaoDeProdutos {
  constructor(private readonly portas: PortasDeEdicao) {}

    async propor(scope: VerifiedOrganizationScope, entrada: PedidoEdicao, pergunta: string, anteriores: readonly string[] = []): Promise<RespostaEdicao> {
      const portas = this.portas;
      if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
      const parsed = pedidoEdicao.safeParse(entrada);
      if (!parsed.success) return indisponivel;
      const pedido = parsed.data;
      const literal = normalizar(pergunta);
      if (pedido.campo === 'estoque' && /\b(?:adicion\w*|acrescent\w*|som\w*|aument\w*|retir\w*|remov\w*|reduz\w*|baix\w*|diminu\w*|mais|menos)\b/u.test(literal)) {
        return { mensagem: 'Esta operação define o saldo final. Diga, por exemplo, “deixe o estoque do SKU X em 5”.' };
      }
      // O modelo não pode expandir o alcance, inventar uma referência ou redigir outro valor.
      // A referência pode vir de uma pergunta anterior da conversa; alcance e valor, só da atual.
      if (![...anteriores, pergunta].some(texto => normalizar(texto).includes(normalizar(pedido.referencia)))
          || (pedido.selecao === 'todos' && !/\b(?:todos|todas)\b/u.test(literal))
          || (typeof pedido.valor === 'string' && !pergunta.includes(pedido.valor))
          || (typeof pedido.valor === 'number' && !pergunta.match(/-?\d+(?:[.,]\d+)?/gu)?.includes(String(pedido.valor)))) {
        return { mensagem: 'Informe o produto ou categoria e o novo valor literalmente. Para um lote, diga “todos” ou “todas”.' };
      }
      if (pedido.selecao === 'um') {
        let unico: ProdutoParaEdicao | null = null;
        if (pedido.por === 'sku') {
          const exato = await portas.buscar(scope, pedido);
          if (exato._tag !== 'ok') return indisponivel;
          if (exato.valor.length === 1) unico = exato.valor[0];
        }
        if (!unico) {
          // Ranking determinístico sobre o catálogo escopado: um produto inequívoco segue para a prévia;
          // com dúvida, a pessoa escolhe entre os mais prováveis (um ou vários).
          const catalogo = await portas.catalogo(scope);
          if (catalogo._tag !== 'ok') return indisponivel;
          const decisao = decidirProduto(ranquearProdutos(pedido.referencia, catalogo.valor));
          if (decisao.tipo === 'nenhum') return { mensagem: 'Não encontrei produtos parecidos com “' + pedido.referencia + '”. Tente o SKU ou outra parte do nome.' };
          if (decisao.tipo === 'escolher') {
            const n = decisao.candidatos.length;
            return {
              mensagem: decisao.total > n
                ? 'Encontrei ' + decisao.total + ' produtos parecidos com “' + pedido.referencia + '”. Estes são os ' + n + ' mais prováveis: marque qual (ou quais) quer alterar, ou peça de novo com o SKU.'
                : 'Encontrei ' + n + ' produtos parecidos com “' + pedido.referencia + '”. Marque qual (ou quais) quer alterar.',
              escolha: { pedido, total: decisao.total, candidatos: decisao.candidatos.map(c => ({
                produtoId: c.produto.id, nome: c.produto.nome, codigo: c.produto.codigo })) },
            };
          }
          unico = decisao.candidato.produto;
        }
        return this.montarPrevia(scope, [unico], pedido);
      }
      const encontrados = await portas.buscar(scope, pedido);
      if (encontrados._tag !== 'ok') return indisponivel;
      if (!encontrados.valor.length) return { mensagem: 'Não encontrei produtos ativos com essa referência na organização atual.' };
      if (encontrados.valor.length > 20) return { mensagem: 'Encontrei mais de 20 produtos. Restrinja a seleção; nenhum produto foi alterado.' };
      return this.montarPrevia(scope, encontrados.valor, pedido);
    }

    /** Prévia para os produtos que a pessoa marcou entre os candidatos; IDs revalidados na organização. */
    async proporEscolhidos(scope: VerifiedOrganizationScope, entrada: PedidoEdicao, produtoIds: readonly string[]): Promise<RespostaEdicao> {
      if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
      const parsed = pedidoEdicao.safeParse(entrada);
      const unicos = new Set(produtoIds);
      if (!parsed.success || produtoIds.length < 1 || produtoIds.length > 20 || unicos.size !== produtoIds.length) return indisponivel;
      const produtos = await this.portas.porIds(scope, [...unicos]);
      if (produtos._tag !== 'ok') return indisponivel;
      if (produtos.valor.length !== unicos.size) return { mensagem: 'Algum produto escolhido não está mais ativo nesta organização. Faça o pedido de novo.' };
      return this.montarPrevia(scope, produtos.valor, parsed.data);
    }

    /**
     * Troca um trecho no nome de vários produtos ("troque ':' por ' - ' em todos").
     * O novo nome é calculado no servidor a partir do nome ATUAL lido no Bling;
     * o modelo só informa o trecho e o substituto. Até 20 por prévia: depois de
     * confirmar, o mesmo pedido encontra só os que ainda têm o trecho.
     */
    async proporTrocaNoNome(scope: VerifiedOrganizationScope, intencao: IntencaoTrocarNoNome, mensagem: string, anteriores: readonly string[] = []): Promise<RespostaEdicao> {
      const portas = this.portas;
      if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
      // O pedido pode ter sido explicado em mais de uma mensagem ("…no nome dos rapés" → "isso, por traço").
      const pergunta = [...anteriores, mensagem].join('\n');
      const literal = normalizar(pergunta);
      // O trecho procurado precisa estar escrito; o substituto pode ser descrito ("traço com espaços"),
      // mas letras e números dele também precisam estar na frase. A prévia mostra o resultado exato.
      const letrasDoSubstituto = normalizar(intencao.substituir).match(/[\p{L}\d]+/gu) ?? [];
      if (!pergunta.includes(intencao.procurar) && !literal.includes(normalizar(intencao.procurar))) {
        return { mensagem: 'Escreva o trecho que deve ser trocado entre aspas, por exemplo: troque ":" por " - " em todos os produtos.' };
      }
      if (letrasDoSubstituto.some(p => !literal.includes(p)) || (intencao.filtro && !literal.includes(normalizar(intencao.filtro)))) {
        return { mensagem: 'Informe o trecho, o substituto e (se quiser) quais produtos, literalmente.' };
      }
      if (intencao.procurar === intencao.substituir) return { mensagem: 'O trecho e o substituto são iguais; nada a trocar.' };
      const catalogo = await portas.catalogo(scope);
      if (catalogo._tag !== 'ok') return indisponivel;
      const filtro = normalizar(intencao.filtro);
      const comTrecho = catalogo.valor
        .filter(p => p.nome.includes(intencao.procurar))
        .filter(p => !filtro || normalizar(p.nome).includes(filtro) || normalizar(p.categoria ?? '') === filtro)
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
      if (!comTrecho.length) return { mensagem: 'Nenhum produto ativo tem "' + intencao.procurar + '" no nome' + (filtro ? ' com esse filtro' : '') + '. Nada a alterar.' };
      const itens: ItemEdicao[] = [];
      const limite = portas.agora() + 230_000;
      for (const produto of comTrecho) {
        if (itens.length >= 20) break;
        if (portas.agora() >= limite || !/^\d{1,15}$/u.test(produto.blingId)) return indisponivel;
        const remoto = await portas.ler(produto.blingId, 'nome');
        if (remoto._tag !== 'ok') return indisponivel;
        const novo = trocarTrecho(remoto.valor.nome, intencao.procurar, intencao.substituir);
        if (novo === remoto.valor.nome) continue;
        if (!novo || novo.length > 120) return { mensagem: 'O novo nome de "' + remoto.valor.nome + '" ficaria vazio ou com mais de 120 caracteres. Nada foi alterado.' };
        itens.push({ produtoId: produto.id, blingId: produto.blingId, nome: remoto.valor.nome, codigo: produto.codigo, campo: 'nome', anterior: remoto.valor.nome, valor: novo });
      }
      if (!itens.length) return { mensagem: 'No Bling, esses nomes já não têm "' + intencao.procurar + '". Sincronize o catálogo e tente de novo.' };
      const salva = await portas.guardar(scope, { itens, deposito: null });
      if (salva._tag !== 'ok') return indisponivel;
      const restantes = comTrecho.length - itens.length;
      return {
        mensagem: 'Confira os nomes novos. O Bling só será alterado após sua confirmação.'
          + (restantes > 0 ? ' Esta prévia tem ' + itens.length + ' de ' + comTrecho.length + ' produtos; depois de confirmar, repita o pedido para o próximo lote.' : ''),
        proposta: salva.valor,
      };
    }

    /** Lê o valor atual no Bling e guarda a proposta; nada é enviado ao Bling aqui. */
    private async montarPrevia(scope: VerifiedOrganizationScope, selecionados: readonly ProdutoParaEdicao[], pedido: PedidoEdicao): Promise<RespostaEdicao> {
      const portas = this.portas;
      if (new Set(selecionados.map(p => p.id)).size !== selecionados.length
          || selecionados.some(p => !/^\d{1,15}$/u.test(p.blingId))) return indisponivel;
      let deposito: PropostaEdicao['deposito'] = null;
      if (pedido.campo === 'estoque') {
        const dep = await portas.deposito();
        if (dep._tag !== 'ok') return indisponivel;
        if (!dep.valor) return { mensagem: 'O ajuste exige um único depósito cadastrado, ativo e considerado no saldo do Bling. Use a gestão de estoque para escolher o depósito.' };
        deposito = dep.valor;
      }
      const itens: ItemEdicao[] = [];
      const limiteDaPrevia = portas.agora() + 230_000;
      for (const produto of selecionados) {
        if (portas.agora() >= limiteDaPrevia) return indisponivel;
        const remoto = await portas.ler(produto.blingId, pedido.campo);
        if (remoto._tag !== 'ok') return indisponivel;
        const base = { produtoId: produto.id, blingId: produto.blingId, nome: remoto.valor.nome, codigo: produto.codigo };
        if (pedido.campo === 'estoque') {
          if (remoto.valor.estoque === null) return indisponivel;
          itens.push({ ...base, campo: 'estoque', anterior: remoto.valor.estoque, valor: pedido.valor });
        } else if (pedido.campo === 'nome') {
          itens.push({ ...base, campo: 'nome', anterior: remoto.valor.nome, valor: pedido.valor });
        } else {
          itens.push({ ...base, campo: 'descricao', anterior: remoto.valor.descricao, valor: pedido.valor });
        }
      }
      const salva = await portas.guardar(scope, { itens, deposito });
      if (salva._tag !== 'ok') return indisponivel;
      return { mensagem: 'Confira os produtos e os valores. O Bling só será alterado após sua confirmação.', proposta: salva.valor };
    }

    async confirmar(scope: VerifiedOrganizationScope, chave: string): Promise<RespostaEdicao> {
      const portas = this.portas;
      if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
      const claim = await portas.reivindicar(scope, chave);
      if (claim._tag !== 'ok') return { mensagem: 'Não foi possível conferir a confirmação. Tente novamente com a mesma proposta.' };
      const comando = claim.valor;
      if (comando.estado === 'negada') return { mensagem: 'Proposta ausente, expirada ou de outro usuário. Prepare uma nova prévia.' };
      if (comando.estado !== 'executar') return {
        mensagem: comando.estado === 'concluida' ? 'Resultado da confirmação já registrada.'
          : 'Esta confirmação já foi iniciada. Não será reenviada. Confira os resultados registrados e o Bling antes de criar outra proposta.',
        resultados: comando.resultados,
        emAndamento: comando.estado === 'ocupada',
      };
      const resultados: ResultadoEdicao[] = [];
      const fim = portas.agora() + 230_000;
      const depositoAtual = comando.proposta.deposito ? await portas.deposito() : null;
      const depositoConfere = !comando.proposta.deposito || (depositoAtual?._tag === 'ok'
        && depositoAtual.valor?.id === comando.proposta.deposito.id);
      for (const item of comando.proposta.itens) {
        let estado: ResultadoEdicao['estado'] = 'nao_enviado';
        if (portas.agora() < fim && depositoConfere) {
          const atual = await portas.ler(item.blingId, item.campo);
          const anterior = atual._tag === 'ok' ? atual.valor[item.campo] : null;
          if (atual._tag !== 'ok') estado = 'nao_enviado';
          else if (anterior !== item.anterior) estado = 'alterado_apos_previa';
          else if (anterior === item.valor) estado = 'aplicado';
          else {
            const escrita = await portas.alterar(item, comando.proposta.deposito);
            estado = escrita._tag === 'EscritaAceita' ? 'aplicado'
              : escrita._tag === 'RemotoIndeterminado' ? 'indeterminado' : 'recusado';
          }
        }
        const resultado = { produtoId: item.produtoId, nome: item.nome, estado };
        const registro = await portas.registrar(scope, chave, resultado);
        if (registro._tag !== 'ok') return {
          mensagem: 'O resultado do último item precisa de conferência no Bling. A confirmação não será reenviada automaticamente.',
          resultados,
          emAndamento: true,
        };
        resultados.push(resultado);
      }
      const fimRegistrado = await portas.concluir(scope, chave);
      return { mensagem: fimRegistrado._tag === 'ok'
        ? 'Processamento concluído. Confira o resultado de cada produto.'
        : 'Resultados registrados; o encerramento ainda precisa ser conferido. Não repita a operação com uma nova proposta.',
        resultados, emAndamento: fimRegistrado._tag !== 'ok' };
    }
}

/** Coordena prévia e execução sem permitir que o modelo confirme a própria proposta. */
export function criarEdicaoDeProdutos(portas: PortasDeEdicao) {
  return new EdicaoDeProdutos(portas);
}
