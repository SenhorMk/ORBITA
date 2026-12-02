import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import type { BlingPort } from '@/services/blingPort';
import { statusCanonicos } from '../acoes/acoesDoPainel';

/**
 * Leituras que o agente pode fazer sozinho antes de propor algo: só leitura,
 * sempre filtradas pela organização verificada, com poucas linhas e poucos
 * campos. Nada de CPF/CNPJ, telefone, e-mail ou endereço sai daqui.
 */
export type PedidoEncontrado = { numero: string; cliente: string | null; situacao: string | null; total: number | null; data: string | null };
export type ProdutoEncontrado = { nome: string; sku: string | null; estoque: number | null };

export interface LeiturasDoAgente {
  buscarPedidos(filtro: { numero: string; cliente: string; situacao: string }): Promise<PedidoEncontrado[]>;
  buscarProdutos(texto: string): Promise<ProdutoEncontrado[]>;
  buscarContatos(nome: string): Promise<string[]>;
  situacoes(): Promise<string[]>;
}

const LIMITE = 10;
const escaparLike = (texto: string) => texto.replace(/[%_\\]/gu, m => '\\' + m);
const pedidos = z.array(z.object({
  numero: z.union([z.string(), z.number()]).nullable().transform(v => v === null ? '' : String(v)),
  status: z.string().nullable(), total: z.coerce.number().nullable(), data: z.string().nullable(), cliente_id: z.string().nullable(),
}));
const clientes = z.array(z.object({ id: z.string(), nome: z.string().nullable() }));
const produtos = z.array(z.object({ nome: z.string(), codigo: z.string().nullable(), estoque: z.coerce.number().nullable() }));

export function leiturasDoAgente(banco: SupabaseClient, bling: BlingPort, scope: VerifiedOrganizationScope): LeiturasDoAgente {
  const org = scope.organizationId;
  return {
    async buscarPedidos({ numero, cliente, situacao }) {
      let consulta = banco.from('pedidos').select('numero,status,total,data,cliente_id').eq('organizacao_id', org);
      if (numero.trim()) consulta = consulta.eq('numero', numero.trim());
      const status = situacao.trim() ? statusCanonicos(situacao) : null;
      if (situacao.trim() && !status) return [];
      if (status) consulta = consulta.in('status', status);
      if (cliente.trim()) {
        const achados = await banco.from('clientes').select('id,nome').eq('organizacao_id', org)
          .ilike('nome', '%' + escaparLike(cliente.trim()) + '%').limit(20);
        const lista = clientes.safeParse(achados.data);
        if (achados.error || !lista.success || !lista.data.length) return [];
        consulta = consulta.in('cliente_id', lista.data.map(c => c.id));
      }
      const { data, error } = await consulta.order('data', { ascending: false }).limit(LIMITE);
      const lidos = pedidos.safeParse(data);
      if (error || !lidos.success) throw new Error('Leitura de pedidos indisponível.');
      const ids = [...new Set(lidos.data.map(p => p.cliente_id).filter((id): id is string => !!id))];
      const nomes = new Map<string, string>();
      if (ids.length) {
        const r = await banco.from('clientes').select('id,nome').eq('organizacao_id', org).in('id', ids).limit(ids.length);
        const lista = clientes.safeParse(r.data);
        if (!r.error && lista.success) for (const c of lista.data) nomes.set(c.id, c.nome ?? '');
      }
      return lidos.data.map(p => ({
        numero: p.numero, cliente: p.cliente_id ? nomes.get(p.cliente_id) ?? null : null,
        situacao: p.status, total: p.total, data: p.data?.slice(0, 10) ?? null,
      }));
    },
    async buscarProdutos(texto) {
      // Vírgula, parênteses e aspas mudariam a sintaxe do filtro `or` do PostgREST: saem do termo.
      const limpo = texto.replace(/[,()"'\\]/gu, ' ').trim().slice(0, 80);
      if (!limpo) return [];
      const termo = '%' + escaparLike(limpo) + '%';
      const { data, error } = await banco.from('produtos').select('nome,codigo,estoque')
        .eq('organizacao_id', org).eq('situacao', 'ativo').or('nome.ilike.' + termo + ',codigo.ilike.' + termo).limit(LIMITE);
      const lidos = produtos.safeParse(data);
      if (error || !lidos.success) throw new Error('Leitura de produtos indisponível.');
      return lidos.data.map(p => ({ nome: p.nome, sku: p.codigo, estoque: p.estoque }));
    },
    async buscarContatos(nome) {
      const { data, error } = await banco.from('clientes').select('id,nome').eq('organizacao_id', org)
        .ilike('nome', '%' + escaparLike(nome.trim()) + '%').limit(5);
      const lidos = clientes.safeParse(data);
      if (error || !lidos.success) throw new Error('Leitura de contatos indisponível.');
      return lidos.data.map(c => c.nome ?? '').filter(Boolean);
    },
    async situacoes() {
      const lidas = await bling.obterSituacoesDePedidoDeVenda();
      if (lidas._tag !== 'BlingOk') throw new Error('Situações do Bling indisponíveis.');
      return lidas.value.map(s => s.nome);
    },
  };
}
