import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import type { BlingPort } from '@/services/blingPort';
import { statusCanonicos } from '../acoes/acoesDoPainel';
import { ranquearProdutos } from '../rankingDeProdutos';

/**
 * Leituras que o agente pode fazer sozinho antes de propor algo: só leitura,
 * sempre filtradas pela organização verificada, com poucas linhas e poucos
 * campos. Nada de CPF/CNPJ, telefone, e-mail ou endereço sai daqui.
 */
export type PedidoEncontrado = { numero: string; cliente: string | null; situacao: string | null; total: number | null; data: string | null; pontuacaoCliente?: number };
export type ProdutoEncontrado = { nome: string; sku: string | null; estoque: number | null; pontuacao: number };
export type ContatoEncontrado = { nome: string; pontuacao: number };

export interface LeiturasDoAgente {
  buscarPedidos(filtro: { numero: string; cliente: string; situacao: string }): Promise<PedidoEncontrado[]>;
  buscarProdutos(texto: string): Promise<ProdutoEncontrado[]>;
  buscarContatos(nome: string): Promise<ContatoEncontrado[]>;
  situacoes(): Promise<string[]>;
}

const LIMITE = 10;
const pedidos = z.array(z.object({
  numero: z.union([z.string(), z.number()]).nullable().transform(v => v === null ? '' : String(v)),
  status: z.string().nullable(), total: z.coerce.number().nullable(), data: z.string().nullable(), cliente_id: z.string().nullable(),
}));
const clientes = z.array(z.object({ id: z.string(), nome: z.string().nullable() }));
const produtos = z.array(z.object({ id: z.string(), nome: z.string(), codigo: z.string().nullable(), estoque: z.coerce.number().nullable() }));
/** Catálogo e carteira até 1000: o ranking roda no servidor, como o seletor de produtos da edição. */
const CATALOGO = 1000;
/** Abaixo disso o candidato é ruído (nenhuma palavra buscada bate). */
const PONTUACAO_MINIMA = 0.34;

export function leiturasDoAgente(banco: SupabaseClient, bling: BlingPort, scope: VerifiedOrganizationScope): LeiturasDoAgente {
  const org = scope.organizationId;
  /** O SISTEMA ranqueia (pontuação por palavras, SKU e nome exato, com tolerância a erro de digitação); a IA só interpreta. */
  async function clientesRanqueados(nome: string, limite: number) {
    const { data, error } = await banco.from('clientes').select('id,nome').eq('organizacao_id', org).limit(CATALOGO);
    const lidos = clientes.safeParse(data);
    if (error || !lidos.success) throw new Error('Leitura de contatos indisponível.');
    const carteira = lidos.data.filter(c => c.nome).map(c => ({ id: c.id, nome: c.nome as string, codigo: null }));
    return ranquearProdutos(nome, carteira, limite).filter(c => c.pontuacao >= PONTUACAO_MINIMA);
  }
  return {
    async buscarPedidos({ numero, cliente, situacao }) {
      let consulta = banco.from('pedidos').select('numero,status,total,data,cliente_id').eq('organizacao_id', org);
      if (numero.trim()) consulta = consulta.eq('numero', numero.trim());
      const status = situacao.trim() ? statusCanonicos(situacao) : null;
      if (situacao.trim() && !status) return [];
      if (status) consulta = consulta.in('status', status);
      const pontos = new Map<string, number>();
      if (cliente.trim()) {
        const candidatos = await clientesRanqueados(cliente, 5);
        if (!candidatos.length) return [];
        for (const c of candidatos) pontos.set(c.produto.id, c.pontuacao);
        consulta = consulta.in('cliente_id', [...pontos.keys()]);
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
      return lidos.data
        .map(p => ({
          numero: p.numero, cliente: p.cliente_id ? nomes.get(p.cliente_id) ?? null : null,
          situacao: p.status, total: p.total, data: p.data?.slice(0, 10) ?? null,
          ...(p.cliente_id && pontos.has(p.cliente_id) ? { pontuacaoCliente: pontos.get(p.cliente_id) } : {}),
        }))
        .sort((a, b) => (b.pontuacaoCliente ?? 0) - (a.pontuacaoCliente ?? 0));
    },
    async buscarProdutos(texto) {
      const { data, error } = await banco.from('produtos').select('id,nome,codigo,estoque')
        .eq('organizacao_id', org).eq('situacao', 'ativo').limit(CATALOGO);
      const lidos = produtos.safeParse(data);
      if (error || !lidos.success) throw new Error('Leitura de produtos indisponível.');
      return ranquearProdutos(texto, lidos.data, 5).filter(c => c.pontuacao >= PONTUACAO_MINIMA)
        .map(c => ({ nome: c.produto.nome, sku: c.produto.codigo, estoque: c.produto.estoque, pontuacao: c.pontuacao }));
    },
    async buscarContatos(nome) {
      return (await clientesRanqueados(nome, 5)).map(c => ({ nome: c.produto.nome, pontuacao: c.pontuacao }));
    },
    async situacoes() {
      const lidas = await bling.obterSituacoesDePedidoDeVenda();
      if (lidas._tag !== 'BlingOk') throw new Error('Situações do Bling indisponíveis.');
      return lidas.value.map(s => s.nome);
    },
  };
}
