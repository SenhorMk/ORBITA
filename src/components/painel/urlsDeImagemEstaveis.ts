import type { Produto } from '@/types';

/**
 * Quanto tempo a tela reaproveita a URL assinada de uma foto. A assinatura vale
 * `VALIDADE_DA_LEITURA_ASSINADA_S` (1 h) a partir do servidor; 45 min deixa
 * folga para o relógio e para a latência entre assinar e chegar aqui.
 */
export const REUSO_DA_URL_ASSINADA_MS = 45 * 60_000;

interface UrlGuardada {
  readonly url: string;
  readonly obtidaEm: number;
}

/** Caminho no Storage → última URL assinada recebida para ele. */
export type UrlsGuardadas = Map<string, UrlGuardada>;

/**
 * Mantém a MESMA URL de foto entre releituras do painel.
 *
 * Cada `GET /api/dashboard` assina as fotos de novo, e cada assinatura gera uma
 * URL diferente. Para o navegador e para a CDN do Storage, URL diferente é
 * arquivo novo: a cada releitura (30 s) todas as fotos eram baixadas outra vez,
 * sem acerto no cache. Era a maior parte do egress do Supabase.
 *
 * Aqui, enquanto o caminho da foto não muda e a URL guardada ainda está dentro
 * da janela de reuso, a tela continua com a URL antiga, que já está no cache do
 * navegador. Foto trocada tem caminho novo, então aparece na hora.
 *
 * Só toca em produto com `imagem_storage_path` (foto do ORBITA). A imagem do
 * Bling não é assinada e passa como veio.
 */
export function estabilizarUrlsDeImagem(
  produtos: readonly Produto[],
  guardadas: UrlsGuardadas,
  agora: number,
): Produto[] {
  return produtos.map((produto) => {
    const caminho = produto.imagem_storage_path;
    if (!caminho) return produto;

    const guardada = guardadas.get(caminho);
    if (guardada && agora - guardada.obtidaEm < REUSO_DA_URL_ASSINADA_MS) {
      return produto.imagem_url === guardada.url ? produto : { ...produto, imagem_url: guardada.url };
    }

    if (produto.imagem_url) guardadas.set(caminho, { url: produto.imagem_url, obtidaEm: agora });
    else guardadas.delete(caminho);
    return produto;
  });
}
