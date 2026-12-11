/**
 * Consignação: a remessa tira a mercadoria do estoque (ORBITA e Bling) sem
 * lançar nada no financeiro; o dinheiro entra aos poucos, como pagamento.
 *
 * Quem garante as regras é a RPC `consignacao_operar` (migration 105), numa
 * transação: estoque, itens, títulos e histórico. Este módulo só orquestra a
 * parte que não cabe na transação — o lançamento no Bling, depois de gravado
 * o efeito local — e registra o desfecho de cada lançamento. Escrita
 * indeterminada não é repetida: fica marcada para a pessoa conferir.
 */
import { z } from 'zod';

import type { EscritaRemota, EscritaDeEstoque } from '@/lib/integrations/bling/operacaoRemotaContract';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';

const uuid = z.string().uuid();
const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

const dadosDaRemessaSchema = z.object({
  clienteId: uuid,
  observacao: z.string().trim().max(500).optional(),
  prazoAcerto: data.nullish(),
  itens: z.array(z.object({
    produtoId: uuid,
    quantidade: z.number().int().positive().max(100000),
    precoUnitario: z.number().nonnegative().max(1000000),
  })).min(1).max(100),
});
export const novaRemessaSchema = dadosDaRemessaSchema.extend({ chave: uuid });

export const operacaoDaRemessaSchema = z.discriminatedUnion('operacao', [
  dadosDaRemessaSchema.extend({ operacao: z.literal('editar'), revisao: z.number().int().nonnegative() }),
  z.object({
    operacao: z.literal('pagamento'),
    valor: z.number().positive().max(10000000),
    data: data.optional(),
    formaPagamento: z.string().trim().max(60).optional(),
    observacao: z.string().trim().max(500).optional(),
  }),
  z.object({
    operacao: z.enum(['conferencia', 'devolucao']),
    data: data.optional(),
    observacao: z.string().trim().max(500).optional(),
    itens: z.array(z.object({ itemId: uuid, quantidade: z.number().int().nonnegative().max(100000) })).min(1).max(100),
  }),
  z.object({ operacao: z.literal('encerrar'), observacao: z.string().trim().max(500).optional() }),
  z.object({ operacao: z.literal('reenviar_bling') }),
]);

export type NovaRemessa = z.infer<typeof novaRemessaSchema>;
export type OperacaoDaRemessa = z.infer<typeof operacaoDaRemessaSchema>;

/** Um lançamento no Bling ainda por fazer: a saída de um item ou um item de devolução. */
export interface LancamentoPendente {
  readonly itemId: string;
  readonly blingId: string;
  readonly quantidade: number;
  /** null = saída da remessa; id = evento de devolução. */
  readonly eventoId: string | null;
}

export type ResultadoDaRpc =
  | { readonly _tag: 'ok'; readonly valor: unknown }
  | { readonly _tag: 'recusado'; readonly status: 400 | 404 | 409; readonly mensagem: string }
  | { readonly _tag: 'indisponivel' };

export interface PortasDaConsignacao {
  rpc(scope: VerifiedOrganizationScope, operacao: string, consignacaoId: string | null, dados: unknown): Promise<ResultadoDaRpc>;
  /** Depósito único ativo do Bling; null = há mais de um (não escolhemos por conta própria). */
  deposito(): Promise<{ readonly id: number } | null | 'indisponivel'>;
  lancar(blingId: string, depositoId: number, operacao: 'E' | 'S', quantidade: number, observacoes: string): Promise<EscritaDeEstoque>;
  pendentes(scope: VerifiedOrganizationScope, consignacaoId: string): Promise<{ readonly numero: number; readonly lancamentos: readonly LancamentoPendente[] } | null>;
}

export interface ResumoDoBling {
  readonly lancados: number;
  readonly indeterminados: number;
  readonly falhas: number;
  /** Nada foi tentado: o depósito do Bling não pôde ser escolhido com segurança. */
  readonly semDeposito: boolean;
  readonly motivos?: readonly string[];
}

export type DesfechoDaConsignacao =
  | { readonly _tag: 'ok'; readonly id: string; readonly numero?: number; readonly bling?: ResumoDoBling }
  | { readonly _tag: 'recusado'; readonly status: 400 | 404 | 409; readonly mensagem: string }
  | { readonly _tag: 'integracao_bloqueada'; readonly id: string; readonly mensagem: string; readonly bling?: ResumoDoBling; readonly dadosSalvos?: boolean }
  | { readonly _tag: 'indisponivel' };

const criada = z.object({
  id: uuid,
  numero: z.number().int().positive(),
  itens: z.array(z.object({ itemId: uuid, blingId: z.string().min(1), quantidade: z.number().int().positive() })),
});
const devolvida = z.object({
  eventoId: uuid,
  itens: z.array(z.object({ itemId: uuid, blingId: z.string().min(1), quantidade: z.number().int().positive() })),
});
const editada = z.object({
  numero: z.number().int().positive(),
  itens: z.array(z.object({ itemId: uuid, eventoId: uuid.nullable(), blingId: z.string().min(1), quantidade: z.number().int().positive() })),
});

function estadoDoLancamento(escrita: EscritaRemota): 'lancado' | 'indeterminado' | 'falhou' {
  if (escrita._tag === 'EscritaAceita') return 'lancado';
  return escrita._tag === 'RemotoIndeterminado' ? 'indeterminado' : 'falhou';
}

/** Categorias nossas: nenhum texto ou corpo sensível do provedor chega à tela. */
function motivoDaFalha(escrita: EscritaRemota): string | null {
  if (escrita._tag === 'RemotoLimitado') return 'Limite de requisições do Bling atingido. Aguarde antes de reenviar.';
  if (escrita._tag === 'RemotoAusente') return 'Produto não encontrado no Bling. Confira o vínculo do produto.';
  if (escrita._tag !== 'RemotoRecusou') return null;
  if (escrita.status === 401) return 'A conexão com o Bling precisa ser renovada.';
  if (escrita.status === 403) return 'O Bling não autorizou movimentar estoque. Confira as permissões da integração.';
  if (escrita.status === 400 || escrita.status === 422) return 'O Bling recusou os dados da movimentação. Confira produto, depósito e quantidade.';
  return 'O Bling recusou a movimentação. Confira a integração antes de reenviar.';
}

const tentativaDeLancamento = z.object({
  tentativa: uuid,
  blingId: z.string().regex(/^\d+$/u),
  quantidade: z.number().int().positive(),
  operacao: z.enum(['E', 'S']),
  depositoId: z.number().int().positive().safe(),
});

async function lancarNoBling(
  portas: PortasDaConsignacao,
  scope: VerifiedOrganizationScope,
  consignacaoId: string,
  numero: number,
  lancamentos: readonly LancamentoPendente[],
): Promise<ResumoDoBling> {
  const resumo = { lancados: 0, indeterminados: 0, falhas: 0, semDeposito: false };
  const motivos = new Set<string>();
  if (lancamentos.length === 0) return resumo;
  const deposito = await portas.deposito();

  for (const item of lancamentos) {
    // A RPC trava a remessa, relê a quantidade atual e reserva uma única
    // tentativa ANTES do HTTP. Edição/reenvio concorrentes não repetem a baixa.
    const reserva = await portas.rpc(scope, 'reivindicar_bling', consignacaoId, {
      itemId: item.itemId, eventoId: item.eventoId, depositoId: deposito && deposito !== 'indisponivel' ? deposito.id : null,
    });
    if (reserva._tag !== 'ok') { resumo.indeterminados += 1; break; }
    if (reserva.valor === null) continue;
    if (z.object({ semDeposito: z.literal(true) }).safeParse(reserva.valor).success) { resumo.semDeposito = true; break; }
    const tentativa = tentativaDeLancamento.safeParse(reserva.valor);
    if (!tentativa.success) { resumo.indeterminados += 1; break; }
    const { operacao, quantidade, blingId, tentativa: token, depositoId } = tentativa.data;
    const observacoes = item.eventoId === null
      ? `ORBITA: remessa em consignação nº ${numero}`
      : `ORBITA: ajuste da consignação nº ${numero}`;
    const escrita = await portas.lancar(blingId, depositoId, operacao, quantidade, observacoes);
    const estado = estadoDoLancamento(escrita);
    const motivo = motivoDaFalha(escrita);
    const registro = await portas.rpc(scope, 'registrar_bling', consignacaoId, {
      itemId: item.itemId, eventoId: item.eventoId, estado, tentativa: token, motivo,
      lancamentoId: escrita._tag === 'EscritaAceita' ? escrita.lancamentoId : undefined,
    });
    // A reserva permanece indeterminada se o registro se perder. Não oferecer
    // reenvio como se fosse uma recusa comprovada.
    if (registro._tag !== 'ok') { resumo.indeterminados += 1; break; }
    if (estado === 'lancado') resumo.lancados += 1;
    else if (estado === 'indeterminado') resumo.indeterminados += 1;
    else resumo.falhas += 1;
    if (motivo) motivos.add(motivo);
    if (estado !== 'lancado') break;
  }
  return motivos.size ? { ...resumo, motivos: [...motivos] } : resumo;
}

const estadoDaIntegracaoSchema = z.object({ pendencias: z.number().int().nonnegative(), indeterminados: z.number().int().nonnegative() });
const ERRO_DA_INTEGRACAO = 'Erro na integração com o Bling. A consignação não foi concluída e está bloqueada para evitar lançamentos duplicados.';

async function estadoDaIntegracao(portas: PortasDaConsignacao, scope: VerifiedOrganizationScope, id: string) {
  const resultado = await portas.rpc(scope, 'verificar_bling', id, {});
  if (resultado._tag !== 'ok') return null;
  const estado = estadoDaIntegracaoSchema.safeParse(resultado.valor);
  return estado.success ? estado.data : null;
}

async function concluirIntegracao(portas: PortasDaConsignacao, scope: VerifiedOrganizationScope, id: string, bling: ResumoDoBling): Promise<DesfechoDaConsignacao> {
  const estado = await estadoDaIntegracao(portas, scope, id);
  if (!estado || estado.pendencias > 0 || bling.falhas > 0 || bling.indeterminados > 0 || bling.semDeposito) {
    return { _tag: 'integracao_bloqueada', id, mensagem: [ERRO_DA_INTEGRACAO, ...(bling.motivos ?? [])].join(' '), bling };
  }
  return { _tag: 'ok', id, bling };
}

export async function criarRemessa(portas: PortasDaConsignacao, scope: VerifiedOrganizationScope, pedido: NovaRemessa): Promise<DesfechoDaConsignacao> {
  const deposito = await portas.deposito();
  if (!deposito || deposito === 'indisponivel') return { _tag: 'recusado', status: 409, mensagem: 'Não foi possível confirmar o depósito no Bling. Nenhuma nova consignação foi concluída.' };
  const resultado = await portas.rpc(scope, 'criar', null, pedido);
  if (resultado._tag !== 'ok') return resultado;
  const remessa = criada.safeParse(resultado.valor);
  if (!remessa.success) return { _tag: 'indisponivel' };
  const { id, numero, itens } = remessa.data;
  const estado = await estadoDaIntegracao(portas, scope, id);
  if (!estado || estado.indeterminados > 0) return { _tag: 'integracao_bloqueada', id, mensagem: ERRO_DA_INTEGRACAO };
  const bling = await lancarNoBling(portas, scope, id, numero, itens.map(i => ({ ...i, eventoId: null })));
  const concluida = await concluirIntegracao(portas, scope, id, bling);
  return concluida._tag === 'ok' ? { ...concluida, numero } : concluida;
}

export async function operarRemessa(
  portas: PortasDaConsignacao,
  scope: VerifiedOrganizationScope,
  consignacaoId: string,
  pedido: OperacaoDaRemessa,
): Promise<DesfechoDaConsignacao> {
  if (pedido.operacao === 'reenviar_bling') {
    const estado = await estadoDaIntegracao(portas, scope, consignacaoId);
    if (!estado || estado.indeterminados > 0) return { _tag: 'integracao_bloqueada', id: consignacaoId, mensagem: ERRO_DA_INTEGRACAO };
    const pendentes = await portas.pendentes(scope, consignacaoId);
    if (pendentes === null) return { _tag: 'recusado', status: 404, mensagem: 'Remessa não encontrada.' };
    const bling = await lancarNoBling(portas, scope, consignacaoId, pendentes.numero, pendentes.lancamentos);
    return concluirIntegracao(portas, scope, consignacaoId, bling);
  }

  const { operacao, ...dados } = pedido;
  const resultado = await portas.rpc(scope, operacao, consignacaoId, dados);
  if (resultado._tag !== 'ok') return resultado;
  if (operacao === 'editar') {
    const edicao = editada.safeParse(resultado.valor);
    if (!edicao.success) return { _tag: 'indisponivel' };
    const bling = await lancarNoBling(portas, scope, consignacaoId, edicao.data.numero, edicao.data.itens);
    const conclusao = await concluirIntegracao(portas, scope, consignacaoId, bling);
    return conclusao._tag === 'integracao_bloqueada'
      ? { ...conclusao, dadosSalvos: true, mensagem: `Dados da edição salvos. ${conclusao.mensagem}` } : conclusao;
  }
  if (operacao !== 'devolucao') return { _tag: 'ok', id: consignacaoId };

  const devolucao = devolvida.safeParse(resultado.valor);
  if (!devolucao.success) return { _tag: 'indisponivel' };
  const pendentes = await portas.pendentes(scope, consignacaoId);
  const bling = await lancarNoBling(portas, scope, consignacaoId, pendentes?.numero ?? 0,
    devolucao.data.itens.map(i => ({ ...i, eventoId: devolucao.data.eventoId })));
  return concluirIntegracao(portas, scope, consignacaoId, bling);
}
