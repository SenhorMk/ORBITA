import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedOrganizationScope } from '../lib/verifiedOrganizationScope';

const linhas = z.array(z.object({
  id: z.string().uuid(),
  nome: z.string(),
  codigo: z.string().nullable(),
  estoque: z.number().int().nullable(),
  estoque_reservado: z.number().int().nullable(),
}));

/** Leitura estreita do mesmo catálogo usado no painel de produtos. */
export async function lerSaldoDoProduto(banco: SupabaseClient, escopo: VerifiedOrganizationScope, referencia: string) {
  const base = () => banco.from('produtos').select('id,nome,codigo,estoque,estoque_reservado')
    .eq('organizacao_id', escopo.organizationId).eq('situacao', 'ativo').order('id').limit(6);
  const sku = await base().eq('codigo', referencia);
  if (sku.error) throw sku.error;
  if (sku.data?.length) return linhas.parse(sku.data);

  const nomeLiteral = referencia.replace(/[\\%_]/g, caractere => '\\' + caractere);
  const nome = await base().ilike('nome', '%' + nomeLiteral + '%');
  if (nome.error) throw nome.error;
  return linhas.parse(nome.data ?? []);
}

const catalogoComSaldo = z.array(z.object({
  id: z.string().uuid(), nome: z.string(), codigo: z.string().nullable(),
  estoque: z.number().int().nullable(), estoque_reservado: z.number().int().nullable(), categoria_id: z.string().uuid().nullable(),
}));

/**
 * Catálogo ativo inteiro, com saldo e nome da categoria, para o ranking achar o
 * produto pelo jeito que a pessoa fala ("rapé de cacau"), e não só pelo nome literal.
 */
export async function lerCatalogoComSaldo(banco: SupabaseClient, escopo: VerifiedOrganizationScope) {
  const produtos = await banco.from('produtos').select('id,nome,codigo,estoque,estoque_reservado,categoria_id')
    .eq('organizacao_id', escopo.organizationId).eq('situacao', 'ativo').order('id').limit(2000);
  if (produtos.error) throw produtos.error;
  const categorias = await banco.from('categorias').select('id,descricao').eq('organizacao_id', escopo.organizationId).limit(1000);
  if (categorias.error) throw categorias.error;
  const nomes = new Map((categorias.data ?? []).map(c => [String(c.id), typeof c.descricao === 'string' ? c.descricao : '']));
  return catalogoComSaldo.parse(produtos.data ?? []).map(({ categoria_id, ...p }) => ({
    ...p, categoria: categoria_id ? nomes.get(categoria_id) ?? null : null,
  }));
}
