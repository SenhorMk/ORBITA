import { encrypt } from '@/lib/crypto';
import { supabaseServer } from '@/lib/supabaseServer';
import { recordAuditEvent } from '@/services/auditService';
import { testarChaveNoProvedor, type DependenciasDoAssistente, type Falha } from '@/services/sac/assistente/configuracao/servicoDaConfiguracao';
import { organizationContextStatus, type OrganizationContext } from '@/lib/organizationAuthorization';
import { resolveActiveRequestOrganizationContext } from '@/lib/requestOrganizationContext';
import { organizationContextToScope } from '@/lib/verifiedOrganizationScope';
import { NextResponse } from 'next/server';

/** Dependências reais da aba Assistente: banco com service_role, cofre e trilha de auditoria. */
export function dependenciasReais(contexto: OrganizationContext): DependenciasDoAssistente {
  return {
    async rpc(nome, argumentos) {
      const { data, error } = await supabaseServer.rpc(nome, argumentos);
      return { data, error: error ? { code: error.code } : null };
    },
    cifrar: (texto) => encrypt(texto),
    testarChave: testarChaveNoProvedor,
    async auditar(_ator, acao, metadata) {
      await recordAuditEvent(supabaseServer, organizationContextToScope(contexto), { acao, recurso: 'assistente_atendimento', metadata });
    },
    agora: () => new Date(),
  };
}

/** Só dono ou administrador configura o assistente; o banco confere de novo. */
export async function contextoDeGestao(request: Request): Promise<{ contexto: OrganizationContext } | { resposta: NextResponse }> {
  const resultado = await resolveActiveRequestOrganizationContext(request);
  if (resultado._tag !== 'OrganizationContextResolved') {
    return { resposta: NextResponse.json({ success: false, motivo: 'escopo_indisponivel' }, { status: organizationContextStatus(resultado) }) };
  }
  if (!resultado.context.capabilities.has('organization:manage')) {
    return { resposta: NextResponse.json({ success: false, motivo: 'sem_permissao' }, { status: 403 }) };
  }
  return { contexto: resultado.context };
}

/** Sucesso vira `{ success: true, ...dados }`; falha mantém status, motivo e detalhes. */
export function responder(resultado: ({ readonly ok: true } & Record<string, unknown>) | Falha): NextResponse {
  if (resultado.ok) {
    const corpo: Record<string, unknown> = { ...resultado };
    delete corpo.ok;
    return NextResponse.json({ success: true, ...corpo });
  }
  return NextResponse.json({ success: false, motivo: resultado.motivo, detalhes: resultado.detalhes }, { status: resultado.status });
}
