import { mapBlingStatus } from '@/lib/utils';
import { escopoTemCapacidade, type VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import type { RespostaAssistente } from '../contratoAssistenteOrbita';
import {
  conteudoAcao, type ConteudoAcao, type IntencaoCriarContato, type IntencaoSituacaoDePedidos,
  type PropostaAcao, type ResultadoAcao,
} from './contratoAcoes';
import { assinarProposta, verificarProposta } from './propostaAssinada';

/** Pedido local da organização, já filtrado pelo escopo no adaptador. */
export type PedidoLocal = { id: string; numero: string | null; status: string | null; total: number | null; data: string | null };
/** Resposta de uma rota do painel chamada pelo assistente. */
export type RespostaDaRota = { status: number; corpo: Record<string, unknown> | null };

/** Fronteiras externas: banco escopado, Bling e as rotas do painel. `null` = indisponível. */
export interface PortasDasAcoes {
  situacoesDoBling(): Promise<readonly { id: number; nome: string }[] | null>;
  pedidosPorNumeros(numeros: readonly string[]): Promise<readonly PedidoLocal[] | null>;
  /** Até `limite` pedidos com algum destes status canônicos, mais recentes primeiro. */
  pedidosPorStatus(status: readonly string[], limite: number): Promise<readonly PedidoLocal[] | null>;
  statusAtual(pedidoId: string): Promise<string | null | undefined>;
  contatoExistente(nome: string): Promise<boolean | null>;
  /** Rota do painel `POST /api/pedidos/status`. */
  mudarSituacao(pedidoId: string, situacao: { id: number; nome: string }): Promise<RespostaDaRota>;
  /** Rota do painel `POST /api/clientes/update` (sem id = criar). */
  criarContato(dados: { nome: string; tipo: 'F' | 'J' | 'E'; indicadorIe: 1 | 2 | 9 }): Promise<RespostaDaRota>;
  agora(): number;
}

export const LIMITE_DE_PEDIDOS = 40;
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const negada: RespostaAssistente = { mensagem: 'Esta ação exige permissão de gestão na organização ativa.' };
const indisponivel: RespostaAssistente = { mensagem: 'Não consegui preparar a ação agora. Nada foi alterado.' };

function normalizar(texto: string) {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR').replace(/\s+/gu, ' ').trim();
}

function rotuloDoPedido(p: PedidoLocal) {
  const partes = ['Pedido ' + (p.numero || p.id.slice(0, 8))];
  if (p.data) partes.push(p.data.slice(0, 10).split('-').reverse().join('/'));
  if (p.total !== null) partes.push(brl.format(p.total));
  return partes.join(' · ');
}

/** Status canônicos (os do espelho local) que a pessoa quis dizer com "em aberto", "pendente" etc. */
export function statusCanonicos(texto: string): string[] | null {
  const t = normalizar(texto);
  if (!t) return null;
  if (/\baberto\b/u.test(t)) return ['Pendente', 'Aberto'];
  const canonico = mapBlingStatus(t);
  if (canonico === 'Novo' && t !== 'novo') return null;
  return [canonico];
}

/**
 * Palavras do dia a dia que não são nomes de situação no Bling, com o status
 * canônico equivalente. O Bling padrão não tem "Entregue": o fim do pedido é "Atendido".
 */
const SINONIMOS: readonly [RegExp, string][] = [
  [/\b(?:entregue|entregar|enviado|enviar|despachado|finalizado|finalizar|concluido|concluir|pronto|feito|pago)\b/u, 'Atendido'],
  [/\b(?:cancela\w*|desist\w*|estorna\w*)\b/u, 'Cancelado'],
  [/\b(?:andamento|separando|separacao|preparando|producao)\b/u, 'Em Processamento'],
  [/\b(?:aberto|reabr\w*|pendente)\b/u, 'Pendente'],
];

export type SituacaoEscolhida = { id: number; nome: string; porSinonimo: boolean };

/** Escolhe a situação do Bling pelo nome escrito: exato, único parecido, e por fim um sinônimo de uso comum. */
export function escolherSituacao(pedida: string, situacoes: readonly { id: number; nome: string }[]): SituacaoEscolhida | null {
  const alvo = normalizar(pedida);
  if (!alvo) return null;
  const exatas = situacoes.filter(s => normalizar(s.nome) === alvo);
  if (exatas.length === 1) return { ...exatas[0], porSinonimo: false };
  const parecidas = situacoes.filter(s => normalizar(s.nome).includes(alvo) || alvo.includes(normalizar(s.nome)));
  if (parecidas.length === 1) return { ...parecidas[0], porSinonimo: false };
  const canonico = SINONIMOS.find(([padrao]) => padrao.test(alvo))?.[1];
  if (!canonico) return null;
  const equivalentes = situacoes.filter(s => mapBlingStatus(s.nome) === canonico);
  return equivalentes.length === 1 ? { ...equivalentes[0], porSinonimo: true } : null;
}

/** Como o comando se refere aos pedidos, para montar respostas de um clique ("mude o pedido 34 para Atendido"). */
function alvoDoComando(numeros: readonly string[], situacaoAtual: string) {
  if (numeros.length === 1) return 'o pedido ' + numeros[0];
  if (numeros.length > 1) return 'os pedidos ' + numeros.join(', ');
  return 'todos os pedidos ' + situacaoAtual;
}

class AcoesDoPainel {
  constructor(private readonly portas: PortasDasAcoes) {}

  private assinar(scope: VerifiedOrganizationScope, conteudo: ConteudoAcao, dados: Omit<PropostaAcao, 'token' | 'expiraEm' | 'tipo'>): RespostaAssistente {
    const { token, expiraEm } = assinarProposta(scope, conteudo, this.portas.agora());
    return {
      mensagem: 'Confira a prévia. Nada muda até você confirmar.',
      acao: { token, expiraEm, tipo: conteudo.tipo, ...dados },
    };
  }

  /**
   * `anteriores`: perguntas anteriores da conversa. Números e nomes podem ter sido
   * citados nelas ("o pedido 34…" → "isso, atendido!"). O modelo continua sem poder
   * inventar nada: tudo precisa estar escrito em alguma mensagem, e a prévia mostra
   * exatamente o que será feito antes da confirmação.
   */
  async proporSituacao(scope: VerifiedOrganizationScope, intencao: IntencaoSituacaoDePedidos, pergunta: string, anteriores: readonly string[] = []): Promise<RespostaAssistente> {
    if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
    const conversa = [...anteriores, pergunta].join('\n');
    const literal = normalizar(conversa);
    const numeros = [...new Set(intencao.numeros)];
    const numerosCitados: readonly string[] = conversa.match(/\d+/gu) ?? [];
    const situacaoAtual = intencao.situacaoAtual && literal.includes(normalizar(intencao.situacaoAtual)) ? intencao.situacaoAtual : '';
    if (numeros.some(n => !numerosCitados.includes(n))) {
      return { mensagem: 'Não achei esse número de pedido na conversa. Qual é o número do pedido?' };
    }
    if (!numeros.length && !situacaoAtual) return {
      mensagem: 'Quais pedidos? Diga os números (por exemplo, "pedido 34") ou a situação atual deles.',
      sugestoes: intencao.novaSituacao ? ['mude todos os pedidos em aberto para ' + intencao.novaSituacao] : undefined,
    };

    const situacoes = await this.portas.situacoesDoBling();
    if (!situacoes) return indisponivel;
    const alvo = alvoDoComando(numeros, situacaoAtual);
    const opcoes = (filtro: (s: { nome: string }) => boolean = () => true) =>
      situacoes.filter(filtro).slice(0, 8).map(s => 'mude ' + alvo + ' para ' + s.nome);
    const pedida = intencao.novaSituacao && literal.includes(normalizar(intencao.novaSituacao)) ? intencao.novaSituacao : '';
    if (!pedida) return {
      mensagem: (numeros.length === 1 ? 'Pedido ' + numeros[0] : 'Esses pedidos') + ': para qual situação?',
      sugestoes: opcoes(),
    };
    const situacao = escolherSituacao(pedida, situacoes);
    if (!situacao) return {
      mensagem: 'Seu Bling não tem a situação "' + pedida + '". Qual destas?',
      sugestoes: opcoes(),
    };
    // Lote pela situação atual: só com "todos" escrito. Sem ele, oferece o comando completo num clique.
    if (!numeros.length && !/\b(?:todos|todas)\b/u.test(literal)) return {
      mensagem: 'Quer mudar todos os pedidos "' + situacaoAtual + '" para "' + situacao.nome + '"?',
      sugestoes: ['mude todos os pedidos ' + situacaoAtual + ' para ' + situacao.nome],
    };

    let pedidos: readonly PedidoLocal[] | null;
    if (numeros.length) {
      pedidos = await this.portas.pedidosPorNumeros(numeros);
      if (!pedidos) return indisponivel;
      const achados = new Set(pedidos.map(p => p.numero));
      const faltam = numeros.filter(n => !achados.has(n));
      if (faltam.length) return { mensagem: 'Não encontrei ' + (faltam.length === 1 ? 'o pedido ' : 'os pedidos ') + faltam.join(', ') + ' nesta organização. Confira o número.' };
      if (pedidos.length !== numeros.length) return { mensagem: 'Há números repetidos entre pedidos diferentes. Mude esses pedidos pelo painel de vendas.' };
    } else {
      const status = statusCanonicos(situacaoAtual);
      if (!status) return { mensagem: 'Não reconheci a situação atual "' + situacaoAtual + '". Use, por exemplo, em aberto, atendido, cancelado ou em andamento.' };
      pedidos = await this.portas.pedidosPorStatus(status, LIMITE_DE_PEDIDOS + 1);
      if (!pedidos) return indisponivel;
      if (!pedidos.length) return { mensagem: 'Nenhum pedido "' + situacaoAtual + '" encontrado. Nada foi alterado.' };
    }
    const destino = mapBlingStatus(situacao.nome);
    const aMudar = pedidos.filter(p => p.status !== destino || destino === 'Novo');
    if (!aMudar.length) return { mensagem: (pedidos.length === 1 ? 'Esse pedido já está' : 'Esses pedidos já estão') + ' em "' + situacao.nome + '". Nada a fazer.' };
    const avisos: string[] = [];
    if (situacao.porSinonimo) avisos.push('No seu Bling, "' + pedida + '" corresponde à situação "' + situacao.nome + '".');
    avisos.push('No Bling, mudar a situação pode lançar ou estornar estoque e contas, conforme a configuração de "' + situacao.nome + '".');
    if (pedidos.length > LIMITE_DE_PEDIDOS) avisos.push('Há mais de ' + LIMITE_DE_PEDIDOS + ' pedidos: esta prévia tem os ' + LIMITE_DE_PEDIDOS + ' mais recentes. Depois de confirmar, peça de novo para o próximo lote.');
    const lote = aMudar.slice(0, LIMITE_DE_PEDIDOS);
    return this.assinar(scope, {
      tipo: 'mudar_situacao_pedidos', situacao: { id: situacao.id, nome: situacao.nome },
      pedidos: lote.map(p => ({ pedidoId: p.id, rotulo: rotuloDoPedido(p), statusAnterior: p.status ?? '' })),
    }, {
      titulo: 'Mudar ' + (lote.length === 1 ? 'o pedido ' + (lote[0].numero ?? '') : lote.length + ' pedidos') + ' para "' + situacao.nome + '"',
      itens: lote.map(p => ({ ref: p.id, rotulo: rotuloDoPedido(p), de: p.status ?? 'sem situação', para: situacao.nome })),
      avisos: avisos.slice(0, 5),
    });
  }

  async proporContato(scope: VerifiedOrganizationScope, intencao: IntencaoCriarContato, pergunta: string, anteriores: readonly string[] = []): Promise<RespostaAssistente> {
    if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
    const conversa = normalizar([...anteriores, pergunta].join('\n'));
    const nome = intencao.nome.trim();
    if (!conversa.includes(normalizar(nome))) return { mensagem: 'Qual o nome do contato, exatamente como deve ser cadastrado?' };
    // Tipo de pessoa e contribuinte são escolhas fiscais: precisam estar escritas na conversa, nada é deduzido.
    // A mensagem atual tem prioridade; a conversa só completa o que faltou nela.
    const atual = normalizar(pergunta);
    const tipoEm = (t: string) => /\bjuridic\w*|\bpj\b|\bempresa\b/u.test(t) ? 'J' as const : /\bfisic\w*|\bpf\b/u.test(t) ? 'F' as const : /\bestrangeir\w*/u.test(t) ? 'E' as const : null;
    const indicadorEm = (t: string) => /\bnao contribuinte\b|\bnao e contribuinte\b|\bnao contribui\b/u.test(t) ? 9 as const
      : /\bisent\w*/u.test(t) ? 2 as const : /\bcontribuinte\b/u.test(t) ? 1 as const : null;
    const tipo = tipoEm(atual) ?? tipoEm(conversa);
    const indicador = indicadorEm(atual) ?? indicadorEm(conversa);
    if (!tipo || !indicador) {
      const comTipo = (t: string) => tipo ? '' : t;
      const combinacoes = tipo
        ? ['não contribuinte', 'contribuinte', 'isento'].map(ie => 'crie o contato ' + nome + ', ' + ({ F: 'pessoa física', J: 'pessoa jurídica', E: 'estrangeiro' } as const)[tipo] + ', ' + ie)
        : ['pessoa física, não contribuinte', 'pessoa jurídica, contribuinte', 'pessoa jurídica, não contribuinte', 'pessoa jurídica, isento']
          .map(c => 'crie o contato ' + nome + ', ' + c);
      return {
        mensagem: 'Para cadastrar ' + nome + ' no Bling: ' + comTipo('pessoa física ou jurídica? ') + (indicador ? '' : 'Contribuinte de ICMS, isento ou não contribuinte?'),
        sugestoes: combinacoes,
      };
    }
    const existe = await this.portas.contatoExistente(nome);
    if (existe === null) return indisponivel;
    const nomesIe = { 1: 'Contribuinte ICMS', 2: 'Contribuinte isento', 9: 'Não contribuinte' } as const;
    const nomesTipo = { F: 'Pessoa física', J: 'Pessoa jurídica', E: 'Estrangeiro' } as const;
    const avisos = ['CPF/CNPJ, telefone e e-mail não passam pelo assistente: complete no painel de clientes, se precisar.'];
    if (existe) avisos.unshift('Já existe um contato com esse nome. Confirmar cria outro com o mesmo nome.');
    return this.assinar(scope, { tipo: 'criar_contato', nome, tipoPessoa: tipo, indicadorIe: indicador }, {
      titulo: 'Criar contato no ORBITA e no Bling',
      itens: [{ ref: 'contato', rotulo: nome, para: nomesTipo[tipo] + ' · ' + nomesIe[indicador] }],
      avisos,
    });
  }

  /** Executa a proposta assinada chamando as rotas do painel, item por item. */
  async confirmar(scope: VerifiedOrganizationScope, token: string): Promise<RespostaAssistente> {
    if (!escopoTemCapacidade(scope, 'organization:manage')) return negada;
    const verificada = verificarProposta(scope, token, this.portas.agora());
    if (verificada._tag === 'expirada') return { mensagem: 'A prévia expirou. Peça de novo para gerar uma atual.' };
    if (verificada._tag !== 'valida') return { mensagem: 'Prévia inválida ou de outra pessoa. Peça de novo.' };
    const parsed = conteudoAcao.safeParse(verificada.conteudo);
    if (!parsed.success) return { mensagem: 'Prévia inválida. Peça de novo.' };
    const conteudo = parsed.data;
    const resultados: ResultadoAcao[] = [];
    const fim = this.portas.agora() + 240_000;

    if (conteudo.tipo === 'criar_contato') {
      const resposta = await this.portas.criarContato({ nome: conteudo.nome, tipo: conteudo.tipoPessoa, indicadorIe: conteudo.indicadorIe });
      resultados.push({ ref: 'contato', rotulo: conteudo.nome, ...estadoDaRota(resposta) });
    } else {
      const destino = mapBlingStatus(conteudo.situacao.nome);
      for (const pedido of conteudo.pedidos) {
        if (this.portas.agora() >= fim) { resultados.push({ ref: pedido.pedidoId, rotulo: pedido.rotulo, estado: 'nao_enviado', detalhe: 'Tempo esgotado; peça de novo para os restantes.' }); continue; }
        // Confere antes de enviar: se já mudou (outra pessoa, um clique duplo), não reenvia.
        const atual = await this.portas.statusAtual(pedido.pedidoId);
        if (atual === undefined) { resultados.push({ ref: pedido.pedidoId, rotulo: pedido.rotulo, estado: 'nao_enviado', detalhe: 'Pedido não encontrado.' }); continue; }
        if (atual === null) { resultados.push({ ref: pedido.pedidoId, rotulo: pedido.rotulo, estado: 'nao_enviado', detalhe: 'Não consegui conferir a situação atual.' }); continue; }
        if (destino !== 'Novo' && atual === destino) { resultados.push({ ref: pedido.pedidoId, rotulo: pedido.rotulo, estado: 'ja_estava' }); continue; }
        if (atual !== pedido.statusAnterior) { resultados.push({ ref: pedido.pedidoId, rotulo: pedido.rotulo, estado: 'nao_enviado', detalhe: 'A situação mudou depois da prévia (agora ' + atual + ').' }); continue; }
        const resposta = await this.portas.mudarSituacao(pedido.pedidoId, conteudo.situacao);
        resultados.push({ ref: pedido.pedidoId, rotulo: pedido.rotulo, ...estadoDaRota(resposta) });
      }
    }
    const aplicados = resultados.filter(r => r.estado === 'aplicado' || r.estado === 'ja_estava').length;
    return {
      mensagem: aplicados === resultados.length ? 'Concluído. Confira o resultado de cada item.'
        : 'Processado com pendências: confira os itens abaixo. Itens "indeterminados" devem ser conferidos no Bling antes de repetir.',
      resultadosAcao: resultados,
    };
  }
}

/** Traduz a resposta da rota do painel em recibo, sem repassar texto técnico do provedor. */
export function estadoDaRota(resposta: RespostaDaRota): Pick<ResultadoAcao, 'estado' | 'detalhe'> {
  const corpo = resposta.corpo ?? {};
  const erro = typeof corpo.error === 'string' ? corpo.error.slice(0, 300) : undefined;
  const aviso = typeof corpo.warning === 'string' ? corpo.warning.slice(0, 300) : undefined;
  if (resposta.status >= 200 && resposta.status < 300 && corpo.success !== false) return { estado: 'aplicado', detalhe: aviso };
  if (corpo.reconciliacao || resposta.status === 502 || resposta.status === 504 || resposta.status >= 500) {
    return { estado: 'indeterminado', detalhe: erro ?? 'O Bling não confirmou. Confira no Bling antes de repetir.' };
  }
  return { estado: 'recusado', detalhe: erro };
}

/** Prévia e execução das ações do painel; o modelo nunca confirma a própria proposta. */
export function criarAcoesDoPainel(portas: PortasDasAcoes) {
  return new AcoesDoPainel(portas);
}
