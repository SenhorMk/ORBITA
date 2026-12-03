import bucket from '../../../lib/config/sacEvidenciasBucket.json';

/**
 * Bucket privado das cópias limpas das fotos do SAC (MSG-016). Só WebP: o
 * worker sempre recodifica. A configuração vive no JSON que o script de
 * provisionamento também lê (`npm run storage:status`), uma fonte só.
 */
export const BUCKET_DAS_EVIDENCIAS: string = bucket.id;

/** Validade da URL assinada que o cockpit recebe para ver a foto. */
export const VALIDADE_DA_URL_DA_EVIDENCIA_S = 60;
