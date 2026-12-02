import { z } from 'zod';
import { checkRateLimit, DEFAULT_RATE_LIMIT_POLICIES, rateLimitDenialStatus } from '@/lib/rateLimit';
import { createSupabaseRateLimitStore } from '@/lib/rateLimitStore';
import { resolveVerifiedOrganizationScope } from '@/lib/requestOrganizationContext';
import { supabaseServer } from '@/lib/supabaseServer';
import { escopoTemCapacidade } from '@/lib/verifiedOrganizationScope';
import { criarAcoesDoPainel } from '@/services/assistenteAdministrativo/acoes/acoesDoPainel';
import { acoesDoPainelDoAssistente } from '@/services/assistenteAdministrativo/acoes/adaptadorDasAcoes';
import { bling } from '@/services/bling';
import { rotasDoPainel } from '../../rotasDoPainel';

const confirmacao = z.object({ token: z.string().min(10).max(200_000), organizacaoEsperada: z.string().uuid() }).strict();
const headers = { 'Cache-Control': 'no-store' };

/** Lotes de pedidos chamam a rota de situação um a um. */
export const maxDuration = 300;

/**
 * Confirma uma ação preparada pelo assistente. O corpo só traz o token assinado:
 * pedidos, contatos e valores vêm da prévia que o servidor montou e assinou.
 */
export async function POST(request: Request) {
  const sessao = await resolveVerifiedOrganizationScope(request);
  if (sessao._tag !== 'RequestScopeResolved') return sessao.response;
  const { scope } = sessao;
  if (!escopoTemCapacidade(scope, 'organization:manage')) return Response.json({ mensagem: 'A ação exige permissão de gestão.' }, { status: 403, headers });
  if (process.env.ORBITA_ASSISTENTE_ADMIN_ENABLED !== 'true' || process.env.ORBITA_ASSISTENTE_EDICAO_PRODUTOS_ENABLED !== 'true') {
    return Response.json({ mensagem: 'As alterações pelo assistente estão desabilitadas.' }, { status: 503, headers });
  }
  const entrada = confirmacao.safeParse(await request.json().catch(() => null));
  if (!entrada.success) return Response.json({ mensagem: 'Confirmação inválida.' }, { status: 400, headers });
  if (entrada.data.organizacaoEsperada !== scope.organizationId) return Response.json({ mensagem: 'A organização ativa mudou. Peça de novo.' }, { status: 409, headers });
  const limite = await checkRateLimit(createSupabaseRateLimitStore(supabaseServer), 'assistente_orbita',
    scope.organizationId + ':' + scope.actorId, DEFAULT_RATE_LIMIT_POLICIES.assistente_orbita);
  if (limite._tag !== 'RateLimitAllowed') return Response.json({ mensagem: 'Não foi possível confirmar agora. Tente a mesma prévia em instantes.' }, { status: rateLimitDenialStatus(limite), headers });
  try {
    const acoes = criarAcoesDoPainel(acoesDoPainelDoAssistente(supabaseServer, bling.forVerifiedOrganization(scope), scope, request, rotasDoPainel));
    return Response.json(await acoes.confirmar(scope, entrada.data.token), { headers });
  } catch {
    return Response.json({ mensagem: 'A confirmação precisa de conferência. Confira no painel antes de repetir.' }, { status: 503, headers });
  }
}
