import { z } from 'zod';

import { supabaseServer } from '@/lib/supabaseServer';

import { SupabaseArmazenamentoDeImagem, type ArmazenamentoDeImagemPort } from './armazenamentoDeImagem';
import { criarClienteR2, R2ArmazenamentoDeImagem } from './armazenamentoDeImagemR2';

const Ambiente = z.discriminatedUnion('MEDIA_PROVIDER', [
  z.object({ MEDIA_PROVIDER: z.literal('supabase') }),
  z.object({
    MEDIA_PROVIDER: z.literal('r2'),
    R2_ENDPOINT: z.string().url().refine((u) => u.startsWith('https://') && new URL(u).hostname.endsWith('.r2.cloudflarestorage.com')),
    R2_BUCKET: z.string().min(3),
    R2_ACCESS_KEY_ID: z.string().min(1),
    R2_SECRET_ACCESS_KEY: z.string().min(1),
  }),
]);

/**
 * Onde ficam as fotos de produto: `MEDIA_PROVIDER=supabase` (padrão) ou `r2`.
 *
 * Com `r2` e alguma variável faltando, falha alto em vez de cair no Supabase:
 * gravar no lugar errado em silêncio deixaria fotos que a leitura não acha.
 * A troca é por variável de ambiente; voltar é trocar de novo (as fotos
 * enviadas no meio-tempo precisam ser copiadas de volta com
 * `scripts/copiar-fotos-entre-armazenamentos.mjs`).
 */
export function escolherArmazenamentoDeImagem(
  ambiente: Readonly<Record<string, string | undefined>>,
): ArmazenamentoDeImagemPort {
  const lido = Ambiente.safeParse({ ...ambiente, MEDIA_PROVIDER: ambiente.MEDIA_PROVIDER || 'supabase' });
  if (!lido.success) {
    // Só os nomes dos campos: os valores podem ser segredos.
    const campos = [...new Set(lido.error.issues.map((i) => i.path.join('.')))].join(', ');
    throw new Error(`Configuração de MEDIA_PROVIDER inválida: ${campos}`);
  }
  if (lido.data.MEDIA_PROVIDER === 'supabase') return new SupabaseArmazenamentoDeImagem(supabaseServer);
  const r2 = lido.data;
  return new R2ArmazenamentoDeImagem(criarClienteR2({
    endpoint: r2.R2_ENDPOINT, bucket: r2.R2_BUCKET, chaveId: r2.R2_ACCESS_KEY_ID, segredo: r2.R2_SECRET_ACCESS_KEY,
  }), r2.R2_BUCKET);
}

let escolhido: ArmazenamentoDeImagemPort | null = null;

function atual(): ArmazenamentoDeImagemPort {
  escolhido ??= escolherArmazenamentoDeImagem(process.env);
  return escolhido;
}

/**
 * O armazenamento do processo. A escolha acontece na primeira operação, não no
 * import: o build do Next importa as rotas sem as variáveis de produção.
 */
export const armazenamentoDeImagem: ArmazenamentoDeImagemPort = {
  autorizarUpload: (caminho) => atual().autorizarUpload(caminho),
  inspecionar: (caminho) => atual().inspecionar(caminho),
  remover: (caminhos) => atual().remover(caminhos),
  assinarLeituras: (caminhos, validadeS) => atual().assinarLeituras(caminhos, validadeS),
};
