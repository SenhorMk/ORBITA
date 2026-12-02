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
  tipo: z.enum(['mudar_situacao_pedidos', 'criar_contato']),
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
export const conteudoAcao = z.discriminatedUnion('tipo', [conteudoSituacao, conteudoContato]);
export type ConteudoAcao = z.infer<typeof conteudoAcao>;
