/**
 * Leitura das remessas em consignação de uma organização (service role,
 * sempre filtrada pela organização verificada). A escrita é só pela RPC.
 */
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';

import type { Remessa } from '@/lib/consignacao/resumoDaRemessa';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';

const linha = z.object({
  id: z.string(),
  numero: z.number(),
  revisao: z.number().int().nonnegative(),
  situacao: z.enum(['aberta', 'encerrada']),
  observacao: z.string().nullable(),
  prazo_acerto: z.string().nullable(),
  criado_em: z.string(),
  cliente: z.object({ id: z.string(), nome: z.string() }).nullable(),
  itens: z.array(z.object({
    id: z.string(),
    produto_id: z.string(),
    quantidade_enviada: z.number(),
    quantidade_devolvida: z.number(),
    quantidade_vendida: z.number(),
    preco_unitario: z.coerce.number(),
    bling_saida: z.enum(['pendente', 'lancado', 'indeterminado', 'falhou']),
    bling_falha: z.string().nullable(),
    bling_deposito_id: z.coerce.number().int().positive().safe().nullable(),
    produto: z.object({ nome: z.string(), codigo: z.string().nullable() }).nullable(),
  })),
  eventos: z.array(z.object({
    id: z.string(),
    tipo: z.enum(['pagamento', 'conferencia', 'devolucao', 'encerramento', 'edicao']),
    data: z.string(),
    valor: z.coerce.number().nullable(),
    forma_pagamento: z.string().nullable(),
    observacao: z.string().nullable(),
    itens: z.array(z.object({
      itemId: z.string(), quantidade: z.number().optional(), naLoja: z.number().optional(), bling: z.string().optional(),
      falha: z.string().nullable().optional(), operacao: z.string().optional(),
    }).passthrough()),
    criado_em: z.string(),
  })),
});

const SELECAO = `id, numero, revisao, situacao, observacao, prazo_acerto, criado_em,
  cliente:clientes(id, nome),
  itens:consignacao_itens(id, produto_id, quantidade_enviada, quantidade_devolvida, quantidade_vendida, preco_unitario, bling_saida, bling_falha, bling_deposito_id,
    produto:produtos(nome, codigo)),
  eventos:consignacao_eventos(id, tipo, data, valor, forma_pagamento, observacao, itens, criado_em)`;

function paraRemessa(bruta: z.infer<typeof linha>): Remessa {
  return {
    id: bruta.id,
    numero: bruta.numero,
    revisao: bruta.revisao,
    situacao: bruta.situacao,
    cliente: bruta.cliente ?? { id: '', nome: 'Contato removido' },
    observacao: bruta.observacao,
    prazoAcerto: bruta.prazo_acerto,
    criadoEm: bruta.criado_em,
    itens: bruta.itens
      .map(i => ({
        id: i.id,
        produtoId: i.produto_id,
        nome: i.produto?.nome ?? 'Produto removido',
        codigo: i.produto?.codigo ?? null,
        enviada: i.quantidade_enviada,
        devolvida: i.quantidade_devolvida,
        vendida: i.quantidade_vendida,
        precoUnitario: i.preco_unitario,
        blingSaida: i.bling_saida,
        blingFalha: i.bling_falha,
        blingDepositoId: i.bling_deposito_id,
      }))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    eventos: bruta.eventos
      .map(e => ({
        id: e.id, tipo: e.tipo, data: e.data, valor: e.valor, formaPagamento: e.forma_pagamento,
        observacao: e.observacao, itens: e.itens, criadoEm: e.criado_em,
      }))
      .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm)),
  };
}

/** Remessas da organização, das mais novas para as mais antigas (até 300). */
export async function listarRemessas(banco: SupabaseClient, scope: VerifiedOrganizationScope): Promise<Remessa[] | null> {
  const { data, error } = await banco.from('consignacoes').select(SELECAO)
    .eq('organizacao_id', scope.organizationId)
    .order('criado_em', { ascending: false })
    .limit(300);
  if (error) return null;
  const lidas = z.array(linha).safeParse(data ?? []);
  return lidas.success ? lidas.data.map(paraRemessa) : null;
}
