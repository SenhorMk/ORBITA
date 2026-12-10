import { NextResponse } from 'next/server';
import { removerChave, salvarChave } from '@/services/sac/assistente/configuracao/servicoDaConfiguracao';
import { contextoDeGestao, dependenciasReais, responder } from '../dependencias';

export const dynamic = 'force-dynamic';

/** Cadastra e testa a chave de API. A chave nunca volta na resposta, só o final. */
export async function POST(request: Request) {
  const gestao = await contextoDeGestao(request);
  if ('resposta' in gestao) return gestao.resposta;
  try {
    const corpo = await request.json().catch(() => null);
    return responder(await salvarChave(dependenciasReais(gestao.contexto), { organizacaoId: gestao.contexto.organizationId, atorId: gestao.contexto.actorId }, corpo));
  } catch {
    return NextResponse.json({ success: false, motivo: 'indisponivel' }, { status: 503 });
  }
}

export async function DELETE(request: Request) {
  const gestao = await contextoDeGestao(request);
  if ('resposta' in gestao) return gestao.resposta;
  try {
    return responder(await removerChave(dependenciasReais(gestao.contexto), { organizacaoId: gestao.contexto.organizationId, atorId: gestao.contexto.actorId }));
  } catch {
    return NextResponse.json({ success: false, motivo: 'indisponivel' }, { status: 503 });
  }
}
