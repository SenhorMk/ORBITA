/**
 * Consignação — lista e cria remessas.
 *
 * Qualquer membro da organização opera, como na venda manual (ticket 22: um
 * `member` vende). A organização e o ator vêm do escopo verificado; o corpo
 * nunca escolhe organização.
 */
import { NextResponse } from 'next/server';

import { resumirRemessa } from '@/lib/consignacao/resumoDaRemessa';
import { registrarFalhaInterna, MENSAGEM_PUBLICA_DE_FALHA } from '@/lib/observability/falhaInterna';
import { resolveVerifiedOrganizationScope } from '@/lib/requestOrganizationContext';
import { supabaseServer } from '@/lib/supabaseServer';
import { listarRemessas } from '@/repositories/consignacaoRepository';
import { bling } from '@/services/bling';
import { portasDaConsignacao } from '@/services/consignacao/adaptador';
import { criarRemessa, novaRemessaSchema } from '@/services/consignacao/consignacao';

import { hojeEmSaoPaulo } from '../financeiro/hojeEmSaoPaulo';
import { corpoJson, respostaDaConsignacao } from './resposta';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  const scopeResult = await resolveVerifiedOrganizationScope(request);
  if (scopeResult._tag !== 'RequestScopeResolved') return scopeResult.response;
  try {
    const remessas = await listarRemessas(supabaseServer, scopeResult.scope);
    if (remessas === null) {
      return NextResponse.json({ success: false, error: MENSAGEM_PUBLICA_DE_FALHA }, { status: 503 });
    }
    const hoje = hojeEmSaoPaulo();
    return NextResponse.json({
      success: true,
      data: remessas.map(remessa => ({ ...remessa, resumo: resumirRemessa(remessa, hoje) })),
    });
  } catch (error: unknown) {
    registrarFalhaInterna('consignacao.listar', error);
    return NextResponse.json({ success: false, error: MENSAGEM_PUBLICA_DE_FALHA }, { status: 500 });
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const scopeResult = await resolveVerifiedOrganizationScope(request);
  if (scopeResult._tag !== 'RequestScopeResolved') return scopeResult.response;
  const pedido = novaRemessaSchema.safeParse(await corpoJson(request));
  if (!pedido.success) {
    return NextResponse.json({ success: false, error: 'Dados da remessa inválidos.' }, { status: 400 });
  }
  try {
    const { scope } = scopeResult;
    const portas = portasDaConsignacao(supabaseServer, bling.forVerifiedOrganization(scope));
    return respostaDaConsignacao(await criarRemessa(portas, scope, pedido.data));
  } catch (error: unknown) {
    registrarFalhaInterna('consignacao.criar', error);
    return NextResponse.json({ success: false, error: MENSAGEM_PUBLICA_DE_FALHA }, { status: 500 });
  }
}
