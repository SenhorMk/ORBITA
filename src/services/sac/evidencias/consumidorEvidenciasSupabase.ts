/**
 * A porta real do worker de evidências (MSG-016): as RPCs da migration 105, o
 * bucket privado `sac-evidencias` e a credencial da conexão Chatwoot. O
 * cliente é `service_role`; cada chamada é presa à evidência reivindicada e à
 * sua organização, e toda resposta é validada.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

import { conexaoDesligada } from '../../../lib/integrations/conexaoDesligada';
import { credentialsVault } from '../../../lib/integrations/credentialsVault';
import { ChatwootCredentialsPayloadSchema } from '../../chatwoot/chatwootPort';

import { BUCKET_DAS_EVIDENCIAS } from './bucketDasEvidencias';
import { origemDe } from './baixadorSeguro';
import type { EvidenciaReivindicada, OrigensDaConexao, PortaDoConsumidorEvidencias, RemocaoReivindicada } from './consumidorEvidencias';

const ReivindicadaSchema = z.array(z.object({
  evidencia_id: z.string().uuid(),
  organizacao_id: z.string().uuid(),
  conexao_id: z.string().uuid().nullable(),
  origem_url: z.string().min(1),
  tentativas: z.coerce.number().int().min(1),
  fencing_token: z.coerce.number().int().positive(),
}));

const RemocaoSchema = z.array(z.object({ remocao_id: z.coerce.number().int().positive(), caminho: z.string().min(1) }));
const StatusSchema = z.enum(['limpa', 'rejeitada', 'pendente', 'posse_perdida', 'removido', 'adiado']);

/** Mesmo padrão da conexão quando ela não declara `api_url` (ver `chatwootAdapter`). */
const ORIGEM_PADRAO_DO_CHATWOOT = process.env.CHATWOOT_DEFAULT_API_URL || 'https://app.chatwoot.com';

export function criarPortaDoConsumidorEvidencias(
  supabase: SupabaseClient,
  /** Origens de storage aceitas além da instância (S3 do Chatwoot, por exemplo). */
  origensExtras: ReadonlySet<string> = new Set(),
): PortaDoConsumidorEvidencias {
  const bucket = () => supabase.storage.from(BUCKET_DAS_EVIDENCIAS);
  return {
    async reivindicar({ workerId, limite, leaseSegundos }): Promise<readonly EvidenciaReivindicada[]> {
      const { data, error } = await supabase.rpc('reivindicar_evidencias_sac', { p_worker: workerId, p_limite: limite, p_lease_seg: leaseSegundos });
      if (error) throw new Error('Falha ao reivindicar evidências.');
      return ReivindicadaSchema.parse(data ?? []).map((l) => ({
        evidenciaId: l.evidencia_id,
        organizacaoId: l.organizacao_id,
        conexaoId: l.conexao_id,
        origemUrl: l.origem_url,
        tentativas: l.tentativas,
        fencingToken: l.fencing_token,
      }));
    },

    async origensDaConexao(organizacaoId, conexaoId): Promise<OrigensDaConexao> {
      const { data: conexao, error } = await supabase
        .from('conexoes_integracao')
        .select('id, status')
        .eq('organizacao_id', organizacaoId)
        .eq('id', conexaoId)
        .eq('provedor', 'chatwoot')
        .maybeSingle();
      if (error) return { _tag: 'Indisponivel' };
      if (!conexao) return { _tag: 'Removida' };
      // Desligada pode voltar: a foto espera, sem buscar nada pela conexão.
      if (conexaoDesligada(conexao.status)) return { _tag: 'Indisponivel' };
      let credenciais: unknown;
      try {
        credenciais = await credentialsVault.getDecryptedCredentials(organizacaoId, conexaoId);
      } catch {
        return { _tag: 'Indisponivel' };
      }
      const lidas = ChatwootCredentialsPayloadSchema.safeParse(credenciais);
      if (!lidas.success) return { _tag: 'Removida' };
      const origem = URL.canParse(lidas.data.api_url ?? ORIGEM_PADRAO_DO_CHATWOOT)
        ? origemDe(new URL(lidas.data.api_url ?? ORIGEM_PADRAO_DO_CHATWOOT))
        : null;
      if (origem === null) return { _tag: 'Removida' };
      return { _tag: 'Origens', origens: new Set([origem, ...origensExtras]) };
    },

    async guardar(caminho, copia) {
      const { error } = await bucket().upload(caminho, copia, { contentType: 'image/webp', upsert: true, cacheControl: '60' });
      return !error;
    },

    async concluir(posse, desfecho) {
      const limpa = desfecho._tag === 'Limpa' ? desfecho : null;
      const rejeitada = desfecho._tag === 'Rejeitada' ? desfecho : null;
      const { data, error } = await supabase.rpc('concluir_evidencia_sac', {
        p_evidencia_id: posse.evidenciaId,
        p_worker: posse.workerId,
        p_fencing: posse.fencingToken,
        p_desfecho: limpa ? 'limpa' : rejeitada ? 'rejeitada' : 'falha',
        p_motivo: rejeitada?.motivo ?? null,
        p_sha256: limpa?.sha256 ?? rejeitada?.sha256 ?? null,
        p_bytes: limpa?.bytes ?? rejeitada?.bytes ?? null,
        p_mime: limpa?.mime ?? rejeitada?.mime ?? null,
        p_largura: limpa?.largura ?? null,
        p_altura: limpa?.altura ?? null,
        p_caminho: limpa?.caminho ?? null,
        p_retry_seg: desfecho._tag === 'Falha' ? desfecho.repetirEmSegundos : 60,
      });
      if (error) throw new Error('Falha ao concluir a evidência.');
      return StatusSchema.parse(data);
    },

    async reivindicarRemocoes({ workerId, limite, leaseSegundos }): Promise<readonly RemocaoReivindicada[]> {
      const { data, error } = await supabase.rpc('reivindicar_remocoes_objetos_sac', { p_worker: workerId, p_limite: limite, p_lease_seg: leaseSegundos });
      if (error) throw new Error('Falha ao reivindicar remoções.');
      return RemocaoSchema.parse(data ?? []).map((l) => ({ remocaoId: l.remocao_id, caminho: l.caminho }));
    },

    async removerObjeto(caminho) {
      // Objeto que já não existe também conta como removido: o Storage não acusa erro.
      const { error } = await bucket().remove([caminho]);
      return !error;
    },

    async concluirRemocao(remocaoId, workerId, removido) {
      const { data, error } = await supabase.rpc('concluir_remocao_objeto_sac', { p_remocao_id: remocaoId, p_worker: workerId, p_removido: removido });
      if (error) throw new Error('Falha ao concluir a remoção.');
      return StatusSchema.parse(data);
    },
  };
}
