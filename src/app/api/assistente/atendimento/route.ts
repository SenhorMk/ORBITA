import { NextResponse } from 'next/server';
import { CATALOGO_DE_MODELOS, PROVEDORES_DE_IA, custoPorMilMensagens } from '@/services/sac/assistente/configuracao/modelos';
import { PERMISSOES, PRESETS_DE_TOM, TEMAS_DE_POLITICA } from '@/services/sac/assistente/configuracao/configuracao';
import { lerAssistente, salvarAssistente } from '@/services/sac/assistente/configuracao/servicoDaConfiguracao';
import { contextoDeGestao, dependenciasReais, responder } from './dependencias';

export const dynamic = 'force-dynamic';

/** Opções fixas da tela (modelos, presets, permissões, temas). Nada de segredo aqui. */
const OPCOES = {
  modelos: CATALOGO_DE_MODELOS.map((m) => ({ id: m.id, provedor: m.provedor, nome: m.nome, selo: m.selo, resumo: m.resumo,
    custoPorMilMensagens: custoPorMilMensagens(m) })),
  provedores: Object.fromEntries(Object.entries(PROVEDORES_DE_IA).map(([id, p]) => [id, { nome: p.nome, ondeCriarChave: p.ondeCriarChave }])),
  presets: PRESETS_DE_TOM,
  permissoes: PERMISSOES,
  temas: Object.fromEntries(Object.entries(TEMAS_DE_POLITICA).map(([id, t]) => [id, { titulo: t.titulo, exemplos: t.perguntas }])),
};

export async function GET(request: Request) {
  const gestao = await contextoDeGestao(request);
  if ('resposta' in gestao) return gestao.resposta;
  try {
    const resultado = await lerAssistente(dependenciasReais(gestao.contexto), { organizacaoId: gestao.contexto.organizationId, atorId: gestao.contexto.actorId },
      gestao.contexto.organization.nome);
    if (!resultado.ok) return responder(resultado);
    const corpo: Record<string, unknown> = { ...resultado };
    delete corpo.ok;
    return NextResponse.json({ success: true, ...corpo, opcoes: OPCOES });
  } catch {
    return NextResponse.json({ success: false, motivo: 'indisponivel' }, { status: 503 });
  }
}

export async function PUT(request: Request) {
  const gestao = await contextoDeGestao(request);
  if ('resposta' in gestao) return gestao.resposta;
  try {
    const corpo = await request.json().catch(() => null);
    return responder(await salvarAssistente(dependenciasReais(gestao.contexto), { organizacaoId: gestao.contexto.organizationId, atorId: gestao.contexto.actorId }, corpo));
  } catch {
    return NextResponse.json({ success: false, motivo: 'indisponivel' }, { status: 503 });
  }
}
