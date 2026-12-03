import { NextResponse } from 'next/server';
import { z } from 'zod';

import {
  RespostaDaExclusaoSchema,
  RespostaDasEvidenciasSchema,
  VERSAO_DO_CONTRATO_DAS_EVIDENCIAS,
} from '@/lib/integrations/contratoDasEvidencias';
import { organizationContextStatus, type OrganizationCapability, type OrganizationContextResult } from '@/lib/organizationAuthorization';
import { organizationContextToScope, type VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import { EvidenciasIndisponiveis, type ExclusaoDaEvidencia, type LeituraDasEvidencias } from '@/services/sac/evidenciasDaConversa';

export interface DependenciasDasEvidencias {
  readonly resolverContexto: (request: Request) => Promise<OrganizationContextResult>;
  readonly ler: (scope: VerifiedOrganizationScope, conversaId: string) => Promise<LeituraDasEvidencias>;
  readonly excluir: (scope: VerifiedOrganizationScope, evidenciaId: string) => Promise<ExclusaoDaEvidencia>;
}

/** Ver a foto é parte de atender. Excluir apaga dado do cliente: só quem administra a organização. */
const CAPACIDADE_DE_VER: OrganizationCapability = 'organization:access';
const CAPACIDADE_DE_EXCLUIR: OrganizationCapability = 'organization:manage';
const ConversaSchema = z.object({ conversaId: z.string().uuid() });
const EvidenciaIdSchema = z.object({ evidenciaId: z.string().uuid() });

const recusar = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, headers: { 'Cache-Control': 'no-store' } });

type Sessao = { readonly _tag: 'Sessao'; readonly scope: VerifiedOrganizationScope } | { readonly _tag: 'Recusado'; readonly resposta: NextResponse };

async function sessaoCom(deps: DependenciasDasEvidencias, request: Request, capacidade: OrganizationCapability): Promise<Sessao> {
  const contexto = await deps.resolverContexto(request);
  if (contexto._tag !== 'OrganizationContextResolved') {
    const status = organizationContextStatus(contexto);
    return { _tag: 'Recusado', resposta: recusar(status === 503 ? 'Serviço de autorização indisponível' : 'Não autorizado', status) };
  }
  if (!contexto.context.capabilities.has(capacidade)) return { _tag: 'Recusado', resposta: recusar('Sem permissão nesta organização.', 403) };
  return { _tag: 'Sessao', scope: organizationContextToScope(contexto.context) };
}

async function protegido(fazer: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await fazer();
  } catch (erro: unknown) {
    if (erro instanceof EvidenciasIndisponiveis) return recusar('Fotos indisponíveis no momento.', 503);
    throw erro;
  }
}

/** Fotos da conversa (MSG-016), só da organização da sessão. A URL da cópia limpa vale 60 s. */
export function criarRotasDasEvidencias(deps: DependenciasDasEvidencias) {
  return {
    async listar(request: Request) {
      const sessao = await sessaoCom(deps, request, CAPACIDADE_DE_VER);
      if (sessao._tag === 'Recusado') return sessao.resposta;
      const parsed = ConversaSchema.safeParse({ conversaId: new URL(request.url).searchParams.get('conversaId') });
      if (!parsed.success) return recusar('Parâmetro conversaId (UUID) é obrigatório.', 400);
      return protegido(async () => {
        const leitura = await deps.ler(sessao.scope, parsed.data.conversaId);
        if (leitura._tag === 'ConversaNaoEncontrada') return recusar('Conversa não encontrada', 404);
        const corpo = RespostaDasEvidenciasSchema.parse({ success: true, versao: VERSAO_DO_CONTRATO_DAS_EVIDENCIAS, evidencias: leitura.evidencias });
        // A resposta carrega URL assinada: nenhum cache intermediário guarda.
        return NextResponse.json(corpo, { headers: { 'Cache-Control': 'no-store' } });
      });
    },

    async excluir(request: Request) {
      const sessao = await sessaoCom(deps, request, CAPACIDADE_DE_EXCLUIR);
      if (sessao._tag === 'Recusado') return sessao.resposta;
      const parsed = EvidenciaIdSchema.safeParse({ evidenciaId: new URL(request.url).searchParams.get('evidenciaId') });
      if (!parsed.success) return recusar('Parâmetro evidenciaId (UUID) é obrigatório.', 400);
      return protegido(async () => {
        const resultado = await deps.excluir(sessao.scope, parsed.data.evidenciaId);
        if (resultado === 'inexistente') return recusar('Foto não encontrada', 404);
        return NextResponse.json(RespostaDaExclusaoSchema.parse({ success: true, versao: VERSAO_DO_CONTRATO_DAS_EVIDENCIAS, resultado }));
      });
    },
  };
}
