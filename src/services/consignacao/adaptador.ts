/**
 * Portas reais da consignação: a RPC da migration 105 (service role, sempre com
 * a organização verificada) e o Bling da organização.
 */
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';

import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import type { BlingPort } from '@/services/blingPort';

import type { LancamentoPendente, PortasDaConsignacao, ResultadoDaRpc } from './consignacao';

/** Mensagens que a própria RPC levanta: são texto nosso, seguro para a tela. */
function recusaDaRpc(codigo: string | undefined, mensagem: string | undefined): ResultadoDaRpc {
  if (codigo === 'P0001') return { _tag: 'recusado', status: 409, mensagem: mensagem ?? 'A consignação mudou. Atualize a lista.' };
  if (codigo === '22023') return { _tag: 'recusado', status: 400, mensagem: mensagem ?? 'Dados inválidos.' };
  if (codigo === 'P0002') return { _tag: 'recusado', status: 404, mensagem: mensagem ?? 'Não encontrado.' };
  // 23514 também é violação de CHECK, cuja mensagem cita a constraint: frase fixa.
  if (codigo === '23514') return { _tag: 'recusado', status: 409, mensagem: 'Estoque insuficiente para um dos produtos.' };
  return { _tag: 'indisponivel' };
}

const itemPendente = z.object({
  id: z.string(),
  quantidade_enviada: z.number(),
  bling_saida: z.string(),
  produto: z.object({ bling_id: z.string().nullable() }).nullable(),
});
const eventoDeDevolucao = z.object({
  id: z.string(),
  itens: z.array(z.object({
    itemId: z.string(), quantidade: z.number(), blingId: z.string().nullable().optional(), bling: z.string(),
  })),
});

export function portasDaConsignacao(banco: SupabaseClient, bling: BlingPort): PortasDaConsignacao {
  return {
    async rpc(scope: VerifiedOrganizationScope, operacao, consignacaoId, dados) {
      const corpo = z.record(z.string(), z.unknown()).safeParse(dados ?? {});
      if (!corpo.success) return { _tag: 'recusado', status: 400, mensagem: 'Dados inválidos.' };
      const { data, error } = await banco.rpc('consignacao_operar', {
        p_org: scope.organizationId,
        p_ator: scope.actorId,
        p_operacao: operacao,
        p_consignacao: consignacaoId,
        p_dados: { ...corpo.data, protocolo: '2' },
      });
      if (error) return recusaDaRpc(error.code, error.message);
      return { _tag: 'ok', valor: data };
    },

    async deposito() {
      const leitura = await bling.consultarDepositoUnico();
      if (leitura._tag !== 'RemotoPresente') return 'indisponivel';
      return leitura.valor ? { id: leitura.valor.id } : null;
    },

    lancar: (blingId, depositoId, operacao, quantidade, observacoes) =>
      bling.lancarMovimentoNoDeposito(blingId, depositoId, operacao, quantidade, observacoes),

    async pendentes(scope, consignacaoId) {
      const { data: remessa } = await banco.from('consignacoes').select('numero')
        .eq('organizacao_id', scope.organizationId).eq('id', consignacaoId).maybeSingle();
      if (!remessa) return null;
      const [itens, eventos] = await Promise.all([
        banco.from('consignacao_itens').select('id, quantidade_enviada, bling_saida, produto:produtos(bling_id)')
          .eq('organizacao_id', scope.organizationId).eq('consignacao_id', consignacaoId)
          .in('bling_saida', ['pendente', 'falhou']),
        banco.from('consignacao_eventos').select('id, itens')
          .eq('organizacao_id', scope.organizationId).eq('consignacao_id', consignacaoId).in('tipo', ['devolucao', 'edicao']),
      ]);
      const lidos = z.array(itemPendente).safeParse(itens.data);
      const devolucoes = z.array(eventoDeDevolucao).safeParse(eventos.data);
      if (itens.error || eventos.error || !lidos.success || !devolucoes.success) return null;
      const lancamentos: LancamentoPendente[] = [];
      for (const linha of lidos.data) {
        if (linha.produto?.bling_id && linha.quantidade_enviada > 0) {
          lancamentos.push({ itemId: linha.id, blingId: linha.produto.bling_id, quantidade: linha.quantidade_enviada, eventoId: null });
        }
      }
      for (const evento of devolucoes.data) {
        for (const item of evento.itens) {
          if ((item.bling === 'pendente' || item.bling === 'falhou') && item.blingId) {
            lancamentos.push({ itemId: item.itemId, blingId: item.blingId, quantidade: item.quantidade, eventoId: evento.id });
          }
        }
      }
      return { numero: Number((remessa as { numero: number }).numero), lancamentos };
    },
  };
}
