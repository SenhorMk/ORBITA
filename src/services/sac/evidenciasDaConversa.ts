import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

import { MOTIVOS_DE_REJEICAO, type Evidencia } from '@/lib/integrations/contratoDasEvidencias';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import { BUCKET_DAS_EVIDENCIAS, VALIDADE_DA_URL_DA_EVIDENCIA_S } from '@/services/sac/evidencias/bucketDasEvidencias';

/**
 * Leitura e exclusão das fotos de uma conversa (MSG-016), sempre presas à
 * organização da sessão verificada. A URL assinada só é emitida para a cópia
 * limpa, depois de a RPC confirmar que a conversa é da organização.
 */
export class EvidenciasIndisponiveis extends Error {
  constructor() {
    super('Evidências indisponíveis.');
  }
}

export type LeituraDasEvidencias =
  | { readonly _tag: 'Lida'; readonly evidencias: readonly Evidencia[] }
  | { readonly _tag: 'ConversaNaoEncontrada' };

const LinhaSchema = z.object({
  id: z.string().uuid(),
  mensagem_id: z.string().uuid(),
  caso_id: z.string().uuid().nullable(),
  posicao: z.number().int(),
  status: z.enum(['pendente', 'processando', 'limpa', 'rejeitada']),
  motivo: z.enum(MOTIVOS_DE_REJEICAO).nullable(),
  largura: z.number().int().nullable(),
  altura: z.number().int().nullable(),
  caminho_objeto: z.string().nullable(),
  recebida_em: z.string(),
});

const ListaSchema = z.discriminatedUnion('resultado', [
  z.object({ resultado: z.literal('conversa_inexistente') }),
  z.object({ resultado: z.literal('lista'), evidencias: z.array(LinhaSchema).max(30) }),
]);

export async function lerEvidenciasDaConversa(
  supabase: SupabaseClient,
  scope: VerifiedOrganizationScope,
  conversaId: string,
): Promise<LeituraDasEvidencias> {
  const { data, error } = await supabase.rpc('listar_evidencias_da_conversa_sac', {
    p_organizacao_id: scope.organizationId,
    p_conversa_id_local: conversaId,
  });
  if (error) throw new EvidenciasIndisponiveis();
  const lido = ListaSchema.safeParse(data);
  if (!lido.success) throw new EvidenciasIndisponiveis();
  if (lido.data.resultado === 'conversa_inexistente') return { _tag: 'ConversaNaoEncontrada' };

  const linhas = lido.data.evidencias;
  // O caminho tem de ser o da própria evidência nesta organização; qualquer outro não é assinado.
  const caminhos = linhas.flatMap((l) => (l.status === 'limpa' && l.caminho_objeto === `${scope.organizationId}/${l.id}.webp` ? [l.caminho_objeto] : []));
  const urls = new Map<string, string>();
  if (caminhos.length > 0) {
    const { data: assinadas, error: falhaAoAssinar } = await supabase.storage
      .from(BUCKET_DAS_EVIDENCIAS)
      .createSignedUrls(caminhos, VALIDADE_DA_URL_DA_EVIDENCIA_S);
    if (!falhaAoAssinar) {
      for (const a of assinadas) if (!a.error && a.path && a.signedUrl) urls.set(a.path, a.signedUrl);
    }
  }

  return {
    _tag: 'Lida',
    evidencias: linhas.map((l) => ({
      id: l.id,
      mensagemId: l.mensagem_id,
      casoId: l.caso_id,
      posicao: l.posicao,
      status: l.status,
      motivo: l.motivo,
      largura: l.largura,
      altura: l.altura,
      recebidaEm: l.recebida_em,
      url: l.caminho_objeto === null ? null : urls.get(l.caminho_objeto) ?? null,
    })),
  };
}

export type ExclusaoDaEvidencia = 'excluida' | 'ja_excluida' | 'inexistente';

export async function excluirEvidencia(
  supabase: SupabaseClient,
  scope: VerifiedOrganizationScope,
  evidenciaId: string,
): Promise<ExclusaoDaEvidencia> {
  const { data, error } = await supabase.rpc('excluir_evidencia_sac', {
    p_organizacao_id: scope.organizationId,
    p_evidencia_id: evidenciaId,
    p_ator_id: scope.actorId,
  });
  if (error) throw new EvidenciasIndisponiveis();
  const lido = z.enum(['excluida', 'ja_excluida', 'inexistente']).safeParse(data);
  if (!lido.success) throw new EvidenciasIndisponiveis();
  return lido.data;
}
