import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import type { BlingPort } from '@/services/blingPort';
import type { PedidoLocal, PortasDasAcoes, RespostaDaRota } from './acoesDoPainel';

/**
 * Rotas do painel que o assistente reaproveita. Chamá-las em processo, com a
 * MESMA identidade da requisição original (cabeçalhos copiados), garante que
 * escopo, permissão, validação, auditoria e escrita no Bling sejam exatamente
 * os do botão do painel: o assistente não tem um caminho de escrita próprio.
 */
export type RotaDoPainel = (request: Request) => Promise<Response>;
export type RotasDoPainel = { readonly mudarSituacao: RotaDoPainel; readonly salvarCliente: RotaDoPainel };

const COLUNAS = 'id,numero,status,total,data';
const pedidos = z.array(z.object({
  id: z.string().uuid(), numero: z.union([z.string(), z.number()]).nullable().transform(v => v === null ? null : String(v)),
  status: z.string().nullable(), total: z.coerce.number().nullable(), data: z.string().nullable(),
}));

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
  return {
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
