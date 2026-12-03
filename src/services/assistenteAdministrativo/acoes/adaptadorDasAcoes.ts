import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { produtoFormatoSchema, produtoSituacaoSchema, produtoTipoSchema } from '@/lib/config/produtoContract';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import type { BlingPort } from '@/services/blingPort';
import type { PedidoLocal, PortasDasAcoes } from './acoesDoPainel';
import type { RespostaDaRota } from './respostaDaRota';

/**
 * Rotas do painel que o assistente reaproveita. Chamá-las em processo, com a
 * MESMA identidade da requisição original (cabeçalhos copiados), garante que
 * escopo, permissão, validação, auditoria e escrita no Bling sejam exatamente
 * os do botão do painel: o assistente não tem um caminho de escrita próprio.
 */
export type RotaDoPainel = (request: Request) => Promise<Response>;
export type RotasDoPainel = {
  readonly mudarSituacao: RotaDoPainel; readonly salvarCliente: RotaDoPainel; readonly salvarProduto: RotaDoPainel;
  readonly arquivarProduto: RotaDoPainel; readonly emitirNfe: RotaDoPainel; readonly excluirCliente: RotaDoPainel;
  readonly lancarDespesa: RotaDoPainel;
};

const COLUNAS = 'id,numero,status,total,data';
const pedidos = z.array(z.object({
  id: z.string().uuid(), numero: z.union([z.string(), z.number()]).nullable().transform(v => v === null ? null : String(v)),
  status: z.string().nullable(), total: z.coerce.number().nullable(), data: z.string().nullable(),
}));
const produtos = z.array(z.object({
  id: z.string().uuid(), bling_id: z.string().nullable(), nome: z.string(), codigo: z.string().nullable(),
  preco: z.coerce.number().nullable(), categoria_id: z.string().uuid().nullable(),
}));
/** Mesmo esquema de `GET /api/produtos/bling/[blingId]`, que o formulário do painel usa. */
const obrigatorios = z.object({ tipo: produtoTipoSchema, situacao: produtoSituacaoSchema, formato: produtoFormatoSchema, unidade: z.string().trim().min(1).max(6) });
const dataDeSaoPaulo = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Lê uma consulta já escopada; qualquer erro vira `null` (indisponível), nunca lista vazia. */
async function lerLinhas<T>(consulta: PromiseLike<{ data: unknown; error: unknown }>, esquema: z.ZodType<T>): Promise<T | null> {
  try {
    const { data, error } = await consulta;
    const parsed = esquema.safeParse(data);
    return error || !parsed.success ? null : parsed.data;
  } catch {
    return null;
  }
}

function chamar(rota: RotaDoPainel, original: Request, caminho: string) {
  return async (corpo: unknown): Promise<RespostaDaRota> => {
    const cabecalhos = new Headers(original.headers);
    cabecalhos.delete('content-length');
    cabecalhos.set('content-type', 'application/json');
    try {
      const resposta = await rota(new Request(new URL(caminho, original.url), {
        method: 'POST', headers: cabecalhos, body: JSON.stringify(corpo),
      }));
      const json: unknown = await resposta.json().catch(() => null);
      return { status: resposta.status, corpo: json && typeof json === 'object' ? json as Record<string, unknown> : null };
    } catch {
      // Exceção depois do envio pode ter alterado o Bling: indeterminado, nunca recusa.
      return { status: 503, corpo: null };
    }
  };
}

export function acoesDoPainelDoAssistente(
  banco: SupabaseClient, bling: BlingPort, scope: VerifiedOrganizationScope, original: Request, rotas: RotasDoPainel,
): PortasDasAcoes {
  const base = () => banco.from('pedidos').select(COLUNAS).eq('organizacao_id', scope.organizationId);
  const ler = async (consulta: PromiseLike<{ data: unknown; error: unknown }>): Promise<PedidoLocal[] | null> => {
    try {
      const { data, error } = await consulta;
      const parsed = pedidos.safeParse(data);
      return error || !parsed.success ? null : parsed.data;
    } catch {
      return null;
    }
  };
  const mudar = chamar(rotas.mudarSituacao, original, '/api/pedidos/status');
  const salvar = chamar(rotas.salvarCliente, original, '/api/clientes/update');
  const salvarProduto = chamar(rotas.salvarProduto, original, '/api/produtos/update');
  const arquivar = chamar(rotas.arquivarProduto, original, '/api/produtos/arquivar');
  const nfe = chamar(rotas.emitirNfe, original, '/api/nfe');
  const excluir = chamar(rotas.excluirCliente, original, '/api/clientes/delete');
  const despesa = chamar(rotas.lancarDespesa, original, '/api/financeiro');
  const org = scope.organizationId;
  return {
    async produtosAtivos() {
      const lidos = await lerLinhas(banco.from('produtos').select('id,bling_id,nome,codigo,preco,categoria_id')
        .eq('organizacao_id', org).neq('situacao', 'arquivado').limit(2000), produtos);
      return lidos?.map(p => ({
        id: p.id, blingId: p.bling_id && /^\d+$/u.test(p.bling_id) ? p.bling_id : null, nome: p.nome,
        codigo: p.codigo || null, preco: p.preco ?? 0, categoriaId: p.categoria_id,
      })) ?? null;
    },
    async obrigatoriosDoBling(blingId) {
      try {
        const lido = obrigatorios.safeParse(await bling.getProduto(blingId));
        return lido.success ? lido.data : null;
      } catch {
        return null;
      }
    },
    contatos: () => lerLinhas(banco.from('clientes').select('id,nome').eq('organizacao_id', org).limit(2000),
      z.array(z.object({ id: z.string().uuid(), nome: z.string() }))),
    async categorias() {
      const lidas = await lerLinhas(banco.from('categorias').select('id,descricao,bling_id').eq('organizacao_id', org).limit(1000),
        z.array(z.object({ id: z.string().uuid(), descricao: z.string().nullable(), bling_id: z.union([z.string(), z.number()]).nullable() })));
      return lidas?.filter(c => c.descricao?.trim()).map(c => ({
        id: c.id, nome: c.descricao!.trim(), vinculada: c.bling_id !== null && /^\d+$/u.test(String(c.bling_id).trim()),
      })) ?? null;
    },
    async pedidosParaNfe(numeros) {
      const lidos = await lerLinhas(banco.from('pedidos').select('id,numero,bling_id,total,data').eq('organizacao_id', org)
        .in('numero', [...numeros]).limit(numeros.length + 5), z.array(z.object({
        id: z.string().uuid(), numero: z.union([z.string(), z.number()]).transform(String),
        bling_id: z.union([z.string(), z.number()]).nullable(), total: z.coerce.number().nullable(), data: z.string().nullable(),
      })));
      if (!lidos) return null;
      const notas = lidos.length ? await lerLinhas(banco.from('documentos_fiscais').select('pedido_id,numero').eq('organizacao_id', org)
        .in('pedido_id', lidos.map(p => p.id)), z.array(z.object({ pedido_id: z.string(), numero: z.union([z.string(), z.number()]).nullable() }))) : [];
      if (!notas) return null;
      const nota = new Map(notas.map(n => [n.pedido_id, n.numero === null ? '' : String(n.numero)]));
      return lidos.map(p => ({
        id: p.id, numero: p.numero, total: p.total, data: p.data,
        blingId: p.bling_id !== null && /^\d+$/u.test(String(p.bling_id)) ? String(p.bling_id) : null,
        nfeNumero: nota.has(p.id) ? nota.get(p.id) || 's/n' : null,
      }));
    },
    hoje: () => dataDeSaoPaulo.format(new Date()),
    novaChave: () => crypto.randomUUID(),
    salvarProduto: corpo => salvarProduto(corpo),
    arquivarProduto: id => arquivar({ id }),
    emitirNfe: (pedidoId, blingPedidoId) => nfe({ pedidoId, blingPedidoId }),
    excluirContato: id => excluir({ id }),
    lancarDespesa: corpo => despesa(corpo),
    async situacoesDoBling() {
      try {
        const lidas = await bling.obterSituacoesDePedidoDeVenda();
        return lidas._tag === 'BlingOk' ? lidas.value.map(s => ({ id: s.id, nome: s.nome })) : null;
      } catch {
        return null;
      }
    },
    pedidosPorNumeros: numeros => ler(base().in('numero', [...numeros]).limit(numeros.length + 5)),
    pedidosPorStatus: (status, limite) => ler(base().in('status', [...status]).order('data', { ascending: false }).limit(limite)),
    async statusAtual(pedidoId) {
      try {
        const { data, error } = await banco.from('pedidos').select('status')
          .eq('organizacao_id', scope.organizationId).eq('id', pedidoId).maybeSingle();
        if (error) return null;
        if (!data) return undefined;
        return typeof data.status === 'string' ? data.status : '';
      } catch {
        return null;
      }
    },
    async contatoExistente(nome) {
      try {
        const { data, error } = await banco.from('clientes').select('id')
          .eq('organizacao_id', scope.organizationId).ilike('nome', nome.replace(/[%_\\]/gu, m => '\\' + m)).limit(1);
        return error ? null : (data?.length ?? 0) > 0;
      } catch {
        return null;
      }
    },
    mudarSituacao: (pedidoId, situacao) => mudar({ pedidoId, novaSituacaoId: situacao.id, novaSituacaoNome: situacao.nome }),
    criarContato: dados => salvar({ nome: dados.nome, tipo: dados.tipo, indicadorIe: dados.indicadorIe }),
    agora: Date.now,
  };
}
