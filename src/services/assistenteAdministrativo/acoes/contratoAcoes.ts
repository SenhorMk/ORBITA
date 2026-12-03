import { z } from 'zod';

/**
 * Ações do assistente que reaproveitam as operações do painel.
 *
 * O modelo só interpreta o pedido (estas intenções). O servidor resolve os
 * registros dentro da organização, monta a prévia e a assina; a execução chama
 * a MESMA rota que o painel usa, com as mesmas validações, permissões,
 * auditoria e escrita no Bling.
 */
const texto = (max: number) => z.string().trim().min(1).max(max);

/** Mudar a situação de pedidos: por números citados ou por situação atual. */
export const intencaoSituacaoDePedidos = z.object({
  acao: z.literal('mudar_situacao_pedidos'),
  /** Números comerciais citados; vazio quando o pedido usa um filtro de situação. */
  numeros: z.array(z.string().regex(/^\d{1,18}$/u)).max(50),
  /** Situação atual citada ("em aberto", "pendente"...), ou vazio. */
  situacaoAtual: z.string().trim().max(60),
  /** Situação desejada, como o usuário escreveu ("entregue", "atendido"...); vazio = ainda não disse. */
  novaSituacao: z.string().trim().max(60),
}).strict();
export type IntencaoSituacaoDePedidos = z.infer<typeof intencaoSituacaoDePedidos>;

/** Criar um contato (cliente) com os dados fiscais escolhidos pelo usuário. */
export const intencaoCriarContato = z.object({
  acao: z.literal('criar_contato'),
  nome: texto(120),
  tipo: z.enum(['F', 'J', 'E', 'nao_informado']),
  /** Enum de texto (não union de números): a Groq estrita recusa anyOf aninhado sem discriminante. */
  contribuinte: z.enum(['contribuinte', 'isento', 'nao_contribuinte', 'nao_informado']),
}).strict();
export type IntencaoCriarContato = z.infer<typeof intencaoCriarContato>;

/** Trocar um trecho do nome em vários produtos ("troque ':' por ' - ' em todos"). */
export const intencaoTrocarNoNome = z.object({
  acao: z.literal('trocar_trecho_nome'),
  procurar: z.string().min(1).max(60),
  substituir: z.string().max(60),
  /** Parte do nome ou categoria para restringir; vazio = todos os produtos ativos. */
  filtro: z.string().trim().max(120),
}).strict();
export type IntencaoTrocarNoNome = z.infer<typeof intencaoTrocarNoNome>;

/** Mudar o preço de venda de um produto (nome popular ou SKU). */
export const intencaoAlterarPreco = z.object({
  acao: z.literal('alterar_preco'),
  produto: z.string().trim().max(120),
  preco: z.number().nonnegative().max(1_000_000),
}).strict();
export type IntencaoAlterarPreco = z.infer<typeof intencaoAlterarPreco>;

/** Mudar o SKU e/ou a categoria de um produto. Campo vazio = não muda. */
export const intencaoAlterarCadastro = z.object({
  acao: z.literal('alterar_cadastro_produto'),
  produto: z.string().trim().max(120),
  /** Novo SKU (código), exatamente como a pessoa escreveu; vazio = não muda. */
  novoSku: z.string().trim().max(60),
  /** Nome da nova categoria, como a pessoa escreveu; vazio = não muda. */
  novaCategoria: z.string().trim().max(120),
}).strict();
export type IntencaoAlterarCadastro = z.infer<typeof intencaoAlterarCadastro>;

/** Arquivar (inativar) um produto. */
export const intencaoArquivarProduto = z.object({ acao: z.literal('arquivar_produto'), produto: z.string().trim().max(120) }).strict();
export type IntencaoArquivarProduto = z.infer<typeof intencaoArquivarProduto>;

/** Emitir a NF-e de pedidos citados pelo número. */
export const intencaoEmitirNfe = z.object({ acao: z.literal('emitir_nfe'), numeros: z.array(z.string().regex(/^\d{1,18}$/u)).max(20) }).strict();
export type IntencaoEmitirNfe = z.infer<typeof intencaoEmitirNfe>;

/** Excluir um contato (cliente) pelo nome. */
export const intencaoExcluirContato = z.object({ acao: z.literal('excluir_contato'), nome: z.string().trim().max(120) }).strict();
export type IntencaoExcluirContato = z.infer<typeof intencaoExcluirContato>;

/** Lançar uma despesa (conta a pagar). `vencimento` AAAA-MM-DD ou vazio (hoje). */
export const intencaoLancarDespesa = z.object({
  acao: z.literal('lancar_despesa'),
  descricao: z.string().trim().max(200),
  valor: z.number().nonnegative().max(10_000_000),
  vencimento: z.string().max(10),
  pago: z.boolean(),
}).strict();
export type IntencaoLancarDespesa = z.infer<typeof intencaoLancarDespesa>;

/** Linha exibida na prévia: o que muda em cada registro. */
export const linhaDaPrevia = z.object({
  ref: z.string().min(1).max(64),
  rotulo: z.string().max(300),
  de: z.string().max(300).optional(),
  para: z.string().max(300).optional(),
}).strict();

/** Prévia assinada de uma ação genérica, exibida no painel com o botão de confirmar. */
export const propostaAcao = z.object({
  token: z.string().min(10).max(200_000),
  tipo: z.enum(['mudar_situacao_pedidos', 'criar_contato', 'alterar_preco', 'alterar_cadastro_produto', 'arquivar_produto', 'emitir_nfe', 'excluir_contato', 'lancar_despesa']),
  titulo: z.string().max(200),
  itens: z.array(linhaDaPrevia).min(1).max(50),
  avisos: z.array(z.string().max(400)).max(5),
  expiraEm: z.string().datetime({ offset: true }),
}).strict();
export type PropostaAcao = z.infer<typeof propostaAcao>;

/** Recibo por registro. `indeterminado` nunca é sucesso nem recusa: conferir antes de repetir. */
export const resultadoAcao = z.object({
  ref: z.string().min(1).max(64),
  rotulo: z.string().max(300),
  estado: z.enum(['aplicado', 'ja_estava', 'recusado', 'indeterminado', 'nao_enviado']),
  detalhe: z.string().max(400).optional(),
}).strict();
export type ResultadoAcao = z.infer<typeof resultadoAcao>;

/** Conteúdo assinado de cada tipo de ação (o que a confirmação executa). */
export const conteudoSituacao = z.object({
  tipo: z.literal('mudar_situacao_pedidos'),
  situacao: z.object({ id: z.number().int().positive(), nome: texto(60) }).strict(),
  pedidos: z.array(z.object({
    pedidoId: z.string().uuid(), rotulo: z.string().max(300), statusAnterior: z.string().max(60),
  }).strict()).min(1).max(40),
}).strict();
export const conteudoContato = z.object({
  tipo: z.literal('criar_contato'),
  nome: texto(120), tipoPessoa: z.enum(['F', 'J', 'E']), indicadorIe: z.union([z.literal(1), z.literal(2), z.literal(9)]),
}).strict();
const rotulo = z.string().max(300);
/** Campos que o Bling exige no PATCH do produto, lidos dele na prévia (como o painel faz). */
export const obrigatoriosDoProduto = z.object({
  tipo: z.string().max(5), situacao: z.string().max(5), formato: z.string().max(5), unidade: z.string().max(6),
}).strict();
export const conteudoPreco = z.object({
  tipo: z.literal('alterar_preco'),
  preco: z.number().nonnegative().max(1_000_000),
  produto: z.object({
    produtoId: z.string().uuid(), blingId: z.string().regex(/^\d{1,15}$/u), rotulo, precoAnterior: z.number(),
    nome: texto(120), codigo: z.string().max(60).nullable(), categoriaId: z.string().uuid().nullable(), obrigatorios: obrigatoriosDoProduto,
  }).strict(),
}).strict();
/** SKU e/ou categoria novos; o preço vai como estava na prévia (a rota exige o produto inteiro). */
export const conteudoCadastro = z.object({
  tipo: z.literal('alterar_cadastro_produto'),
  codigo: z.string().trim().min(1).max(60).nullable(),
  categoria: z.object({ id: z.string().uuid(), nome: z.string().max(120) }).strict().nullable(),
  produto: z.object({
    produtoId: z.string().uuid(), blingId: z.string().regex(/^\d{1,15}$/u), rotulo, nome: texto(120), preco: z.number().nonnegative(),
    codigo: z.string().max(60).nullable(), categoriaId: z.string().uuid().nullable(), obrigatorios: obrigatoriosDoProduto,
  }).strict(),
}).strict();
export const conteudoArquivar = z.object({
  tipo: z.literal('arquivar_produto'), produto: z.object({ produtoId: z.string().uuid(), rotulo }).strict(),
}).strict();
export const conteudoNfe = z.object({
  tipo: z.literal('emitir_nfe'),
  pedidos: z.array(z.object({ pedidoId: z.string().uuid(), blingId: z.string().regex(/^\d{1,18}$/u), rotulo }).strict()).min(1).max(20),
}).strict();
export const conteudoExcluirContato = z.object({
  tipo: z.literal('excluir_contato'), contato: z.object({ clienteId: z.string().uuid(), rotulo }).strict(),
}).strict();
export const conteudoDespesa = z.object({
  tipo: z.literal('lancar_despesa'),
  descricao: texto(200), valor: z.number().positive().max(10_000_000), dataVencimento: z.string().date(), pago: z.boolean(),
  /** Gerada na prévia: repetir a confirmação não lança a despesa duas vezes (a rota é idempotente por ela). */
  chave: z.string().uuid(),
}).strict();
export const conteudoAcao = z.discriminatedUnion('tipo', [
  conteudoSituacao, conteudoContato, conteudoPreco, conteudoCadastro, conteudoArquivar, conteudoNfe, conteudoExcluirContato, conteudoDespesa,
]);
export type ConteudoAcao = z.infer<typeof conteudoAcao>;
