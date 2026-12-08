import { NextResponse } from 'next/server';

import { MENSAGEM_PUBLICA_DE_FALHA } from '@/lib/observability/falhaInterna';
import type { DesfechoDaConsignacao } from '@/services/consignacao/consignacao';

/** Desfecho da consignação → resposta HTTP. Recusas levam só texto nosso. */
export function respostaDaConsignacao(desfecho: DesfechoDaConsignacao): NextResponse {
  if (desfecho._tag === 'ok') return NextResponse.json({ success: true, data: desfecho });
  if (desfecho._tag === 'recusado') {
    return NextResponse.json({ success: false, error: desfecho.mensagem }, { status: desfecho.status });
  }
  return NextResponse.json({ success: false, error: MENSAGEM_PUBLICA_DE_FALHA }, { status: 503 });
}

export async function corpoJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}
