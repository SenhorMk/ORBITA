/**
 * Consignação — operações numa remessa: pagamento, conferência, devolução,
 * encerramento e reenvio ao Bling do que ficou pendente.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { registrarFalhaInterna, MENSAGEM_PUBLICA_DE_FALHA } from '@/lib/observability/falhaInterna';
import { resolveVerifiedOrganizationScope } from '@/lib/requestOrganizationContext';
import { supabaseServer } from '@/lib/supabaseServer';
import { bling } from '@/services/bling';
import { portasDaConsignacao } from '@/services/consignacao/adaptador';
import { operacaoDaRemessaSchema, operarRemessa } from '@/services/consignacao/consignacao';

import { corpoJson, respostaDaConsignacao } from '../resposta';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, contexto: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const scopeResult = await resolveVerifiedOrganizationScope(request);
  if (scopeResult._tag !== 'RequestScopeResolved') return scopeResult.response;
  const { id } = await contexto.params;
  const consignacaoId = z.string().uuid().safeParse(id);
  const pedido = operacaoDaRemessaSchema.safeParse(await corpoJson(request));
  if (!consignacaoId.success || !pedido.success) {
    return NextResponse.json({ success: false, error: 'Operação inválida.' }, { status: 400 });
  }
  try {
    const { scope } = scopeResult;
    const portas = portasDaConsignacao(supabaseServer, bling.forVerifiedOrganization(scope));
    return respostaDaConsignacao(await operarRemessa(portas, scope, consignacaoId.data, pedido.data));
  } catch (error: unknown) {
    registrarFalhaInterna('consignacao.operar', error);
    return NextResponse.json({ success: false, error: MENSAGEM_PUBLICA_DE_FALHA }, { status: 500 });
  }
}
