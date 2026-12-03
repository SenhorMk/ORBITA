import { z } from 'zod';

/**
 * Contrato HTTP v1 das fotos recebidas no atendimento (MSG-016). O navegador
 * nunca recebe caminho de Storage nem URL de origem: só a URL assinada curta
 * da cópia limpa, e só para quem pode atender na organização da sessão.
 */
export const VERSAO_DO_CONTRATO_DAS_EVIDENCIAS = 1 as const;

export const STATUS_DA_EVIDENCIA = ['pendente', 'processando', 'limpa', 'rejeitada'] as const;
export const MOTIVOS_DE_REJEICAO = [
  'tipo_nao_suportado', 'grande_demais', 'limite_por_mensagem', 'formato_invalido', 'dimensoes_invalidas',
  'malicioso', 'origem_recusada', 'url_expirada', 'indisponivel', 'conexao_indisponivel',
] as const;
export type MotivoDaRejeicao = (typeof MOTIVOS_DE_REJEICAO)[number];

export const EvidenciaSchema = z.object({
  id: z.string().uuid(),
  mensagemId: z.string().uuid(),
  casoId: z.string().uuid().nullable(),
  posicao: z.number().int().min(1).max(10),
  status: z.enum(STATUS_DA_EVIDENCIA),
  motivo: z.enum(MOTIVOS_DE_REJEICAO).nullable(),
  largura: z.number().int().positive().nullable(),
  altura: z.number().int().positive().nullable(),
  recebidaEm: z.string(),
  /** Só para `limpa`, válida por 60 s. `null` quando a assinatura falhou: a tela oferece tentar de novo. */
  url: z.string().url().nullable(),
}).strict();
export type Evidencia = z.infer<typeof EvidenciaSchema>;

export const RespostaDasEvidenciasSchema = z.object({
  success: z.literal(true),
  versao: z.literal(VERSAO_DO_CONTRATO_DAS_EVIDENCIAS),
  evidencias: z.array(EvidenciaSchema).max(30),
}).strict();
export type RespostaDasEvidencias = z.infer<typeof RespostaDasEvidenciasSchema>;

export const RespostaDaExclusaoSchema = z.object({
  success: z.literal(true),
  versao: z.literal(VERSAO_DO_CONTRATO_DAS_EVIDENCIAS),
  resultado: z.enum(['excluida', 'ja_excluida']),
}).strict();
