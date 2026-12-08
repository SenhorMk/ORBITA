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

import type { EscritaRemota } from '@/lib/integrations/bling/operacaoRemotaContract';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';

const uuid = z.string().uuid();
const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

export const novaRemessaSchema = z.object({
  clienteId: uuid,
  observacao: z.string().trim().max(500).optional(),
  prazoAcerto: data.nullish(),
  itens: z.array(z.object({
    produtoId: uuid,
    quantidade: z.number().int().positive().max(100000),
    precoUnitario: z.number().nonnegative().max(1000000),
  })).min(1).max(100),
});

export const operacaoDaRemessaSchema = z.discriminatedUnion('operacao', [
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
  /** A pessoa conferiu no Bling um lançamento indeterminado: entrou ou não. */
  z.object({ operacao: z.literal('conferir_bling'), itemId: uuid, eventoId: uuid.nullable(), entrou: z.boolean() }),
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
  lancar(blingId: string, depositoId: number, operacao: 'E' | 'S', quantidade: number, observacoes: string): Promise<EscritaRemota>;
  pendentes(scope: VerifiedOrganizationScope, consignacaoId: string): Promise<{ readonly numero: number; readonly lancamentos: readonly LancamentoPendente[] } | null>;
}

export interface ResumoDoBling {
  readonly lancados: number;
  readonly indeterminados: number;
  readonly falhas: number;
  /** Nada foi tentado: o depósito do Bling não pôde ser escolhido com segurança. */
  readonly semDeposito: boolean;
}

export type DesfechoDaConsignacao =
  | { readonly _tag: 'ok'; readonly id: string; readonly numero?: number; readonly bling?: ResumoDoBling }
  | { readonly _tag: 'recusado'; readonly status: 400 | 404 | 409; readonly mensagem: string }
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

function estadoDoLancamento(escrita: EscritaRemota): 'lancado' | 'indeterminado' | 'falhou' {
  if (escrita._tag === 'EscritaAceita') return 'lancado';
  return escrita._tag === 'RemotoIndeterminado' ? 'indeterminado' : 'falhou';
}

async function lancarNoBling(
  portas: PortasDaConsignacao,
  scope: VerifiedOrganizationScope,
  consignacaoId: string,
  numero: number,
  lancamentos: readonly LancamentoPendente[],
): Promise<ResumoDoBling> {
  const resumo = { lancados: 0, indeterminados: 0, falhas: 0, semDeposito: false };
  if (lancamentos.length === 0) return resumo;
  const deposito = await portas.deposito();
  if (deposito === null || deposito === 'indisponivel') return { ...resumo, semDeposito: true };

  for (const item of lancamentos) {
    const operacao = item.eventoId === null ? 'S' : 'E';
    const observacoes = item.eventoId === null
      ? `ORBITA: remessa em consignação nº ${numero}`
      : `ORBITA: devolução da consignação nº ${numero}`;
    const estado = estadoDoLancamento(await portas.lancar(item.blingId, deposito.id, operacao, item.quantidade, observacoes));
    if (estado === 'lancado') resumo.lancados += 1;
    else if (estado === 'indeterminado') resumo.indeterminados += 1;
    else resumo.falhas += 1;
    // Se o registro falhar, o item continua pendente/falhou; reenviar só repete
    // o que não foi registrado como lançado ou indeterminado.
    await portas.rpc(scope, 'registrar_bling', consignacaoId, { itemId: item.itemId, eventoId: item.eventoId, estado });
  }
  return resumo;
}

export async function criarRemessa(portas: PortasDaConsignacao, scope: VerifiedOrganizationScope, pedido: NovaRemessa): Promise<DesfechoDaConsignacao> {
  const resultado = await portas.rpc(scope, 'criar', null, pedido);
  if (resultado._tag !== 'ok') return resultado;
  const remessa = criada.safeParse(resultado.valor);
  if (!remessa.success) return { _tag: 'indisponivel' };
  const { id, numero, itens } = remessa.data;
  const bling = await lancarNoBling(portas, scope, id, numero, itens.map(i => ({ ...i, eventoId: null })));
  return { _tag: 'ok', id, numero, bling };
}

export async function operarRemessa(
  portas: PortasDaConsignacao,
  scope: VerifiedOrganizationScope,
  consignacaoId: string,
  pedido: OperacaoDaRemessa,
): Promise<DesfechoDaConsignacao> {
  if (pedido.operacao === 'reenviar_bling') {
    const pendentes = await portas.pendentes(scope, consignacaoId);
    if (pendentes === null) return { _tag: 'recusado', status: 404, mensagem: 'Remessa não encontrada.' };
    const bling = await lancarNoBling(portas, scope, consignacaoId, pendentes.numero, pendentes.lancamentos);
    return { _tag: 'ok', id: consignacaoId, bling };
  }

  if (pedido.operacao === 'conferir_bling') {
    const resultado = await portas.rpc(scope, 'registrar_bling', consignacaoId, {
      itemId: pedido.itemId, eventoId: pedido.eventoId, estado: pedido.entrou ? 'lancado' : 'falhou', conferido: true,
    });
    return resultado._tag === 'ok' ? { _tag: 'ok', id: consignacaoId } : resultado;
  }

  const { operacao, ...dados } = pedido;
  const resultado = await portas.rpc(scope, operacao, consignacaoId, dados);
  if (resultado._tag !== 'ok') return resultado;
  if (operacao !== 'devolucao') return { _tag: 'ok', id: consignacaoId };

  const devolucao = devolvida.safeParse(resultado.valor);
  if (!devolucao.success) return { _tag: 'indisponivel' };
  const pendentes = await portas.pendentes(scope, consignacaoId);
  const bling = await lancarNoBling(portas, scope, consignacaoId, pendentes?.numero ?? 0,
    devolucao.data.itens.map(i => ({ ...i, eventoId: devolucao.data.eventoId })));
  return { _tag: 'ok', id: consignacaoId, bling };
}
