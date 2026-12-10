import { DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { tipoDoCaminho } from '@/lib/config/produtoImagemContract';

import type {
  ArmazenamentoDeImagemPort,
  AutorizacaoDeUpload,
  InspecaoDeObjeto,
  LeiturasAssinadas,
  RemocaoDeObjeto,
} from './armazenamentoDeImagem';

/** Validade da URL de envio: o navegador começa o `PUT` logo depois de recebê-la. */
export const VALIDADE_DO_ENVIO_R2_S = 5 * 60;

/** Fotos são privadas: cache só no navegador de quem tem a URL assinada. */
export const CACHE_DA_FOTO = 'private, max-age=3600';

export interface ConfiguracaoR2 {
  /** O endpoint S3 que o painel do R2 mostra, ex.: `https://<conta>.r2.cloudflarestorage.com`. */
  readonly endpoint: string;
  readonly bucket: string;
  readonly chaveId: string;
  readonly segredo: string;
}

/** As operações do SDK que o adaptador usa, para os testes trocarem por dublês. */
export interface ClienteR2 {
  send(comando: HeadObjectCommand | DeleteObjectsCommand): Promise<unknown>;
  assinar(comando: PutObjectCommand | GetObjectCommand, validadeS: number): Promise<string>;
}

export function criarClienteR2(config: ConfiguracaoR2): ClienteR2 {
  const s3 = new S3Client({
    region: 'auto',
    endpoint: config.endpoint,
    credentials: { accessKeyId: config.chaveId, secretAccessKey: config.segredo },
  });
  return {
    send: (comando) => s3.send(comando as HeadObjectCommand),
    assinar: (comando, validadeS) => getSignedUrl(s3, comando, { expiresIn: validadeS }),
  };
}

function objetoAusente(erro: unknown): boolean {
  const e = erro as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;
}

/**
 * Fotos de produto no Cloudflare R2 (plano de otimização, T04): bucket privado,
 * acesso só por URL pré-assinada no endpoint S3. Mesmo contrato do adaptador do
 * Supabase; a rota não sabe qual dos dois está ligado.
 *
 * O envio é um `PUT` pré-assinado para exatamente o caminho que o servidor
 * escolheu, com o `Content-Type` do caminho e `If-None-Match: *` (não
 * sobrescreve objeto existente). O R2 não limita tamanho numa URL de `PUT`;
 * quem garante tipo e tamanho é a confirmação, que inspeciona o objeto e apaga
 * o que estiver fora da regra.
 */
export class R2ArmazenamentoDeImagem implements ArmazenamentoDeImagemPort {
  constructor(private readonly cliente: ClienteR2, private readonly bucket: string) {}

  async autorizarUpload(caminho: string): Promise<AutorizacaoDeUpload> {
    const tipo = tipoDoCaminho(caminho);
    if (!tipo) return { _tag: 'Indisponivel', causa: new Error('caminho sem tipo de imagem') };
    try {
      const url = await this.cliente.assinar(new PutObjectCommand({
        Bucket: this.bucket, Key: caminho, ContentType: tipo, CacheControl: CACHE_DA_FOTO, IfNoneMatch: '*',
      }), VALIDADE_DO_ENVIO_R2_S);
      // Os cabeçalhos assinados: o navegador precisa mandar exatamente estes.
      const cabecalhos = { 'Content-Type': tipo, 'Cache-Control': CACHE_DA_FOTO, 'If-None-Match': '*' };
      return { _tag: 'Autorizado', token: '', envio: { url, cabecalhos } };
    } catch (causa) {
      return { _tag: 'Indisponivel', causa };
    }
  }

  async inspecionar(caminho: string): Promise<InspecaoDeObjeto> {
    try {
      const cabecalho = await this.cliente.send(new HeadObjectCommand({ Bucket: this.bucket, Key: caminho })) as
        { ContentLength?: number; ContentType?: string };
      return {
        _tag: 'Presente',
        tamanho: typeof cabecalho.ContentLength === 'number' ? cabecalho.ContentLength : null,
        tipo: cabecalho.ContentType || null,
      };
    } catch (causa) {
      return objetoAusente(causa) ? { _tag: 'Ausente' } : { _tag: 'Indisponivel', causa };
    }
  }

  async remover(caminhos: readonly string[]): Promise<RemocaoDeObjeto> {
    if (caminhos.length === 0) return { _tag: 'Removido' };
    try {
      const resposta = await this.cliente.send(new DeleteObjectsCommand({
        Bucket: this.bucket, Delete: { Objects: caminhos.map((Key) => ({ Key })), Quiet: true },
      })) as { Errors?: unknown[] };
      return resposta.Errors?.length ? { _tag: 'Falhou', causa: new Error('remoção parcial no R2') } : { _tag: 'Removido' };
    } catch (causa) {
      return { _tag: 'Falhou', causa };
    }
  }

  async assinarLeituras(caminhos: readonly string[], validadeS: number): Promise<LeiturasAssinadas> {
    try {
      const pares = await Promise.all(caminhos.map(async (caminho) =>
        [caminho, await this.cliente.assinar(new GetObjectCommand({ Bucket: this.bucket, Key: caminho }), validadeS)] as const));
      return { _tag: 'Assinadas', urls: new Map(pares) };
    } catch (causa) {
      return { _tag: 'Indisponivel', causa };
    }
  }
}
