import { createHash } from 'node:crypto';
import path from 'node:path';

import { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createClient } from '@supabase/supabase-js';

import { lerConfiguracaoDesejada } from './storage-bucket-produto-imagens.mjs';

/**
 * Copia as fotos de produto entre o Supabase Storage e o Cloudflare R2
 * (plano de otimização, T04), no MESMO caminho: o banco guarda só o caminho,
 * então nada no banco nem no Bling muda.
 *
 * Seguro por desenho:
 * - sem `--confirmar` só mostra o que faria (nada é gravado);
 * - não sobrescreve: objeto que já existe no destino com o mesmo tamanho é pulado
 *   (rodar de novo continua de onde parou);
 * - depois de gravar, relê o destino e compara o SHA-256 com a origem;
 * - nunca apaga nada na origem.
 *
 * Segredos só no ambiente (`.env`, nunca em argumento):
 * SUPABASE_SERVICE_ROLE_KEY, R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY.
 *
 * ```powershell
 * node --env-file=.env scripts/copiar-fotos-entre-armazenamentos.mjs --url https://<ref>.supabase.co
 * node --env-file=.env scripts/copiar-fotos-entre-armazenamentos.mjs --url https://<ref>.supabase.co --confirmar
 * # volta (R2 → Supabase), se for preciso desligar o R2:
 * node --env-file=.env scripts/copiar-fotos-entre-armazenamentos.mjs --url https://<ref>.supabase.co --de r2 --confirmar
 * ```
 */

const TIPO_POR_EXTENSAO = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const CACHE_DA_FOTO = 'private, max-age=3600';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function tipoDoCaminho(caminho) {
  return TIPO_POR_EXTENSAO[caminho.slice(caminho.lastIndexOf('.') + 1).toLowerCase()] ?? null;
}

function argumento(argv, nome) {
  const i = argv.indexOf(nome);
  return i >= 0 ? argv[i + 1] : undefined;
}

function ladoSupabase(url, chave) {
  const { id } = lerConfiguracaoDesejada();
  const bucket = createClient(url, chave, { auth: { persistSession: false } }).storage.from(id);
  async function listar(prefixo = '') {
    const { data, error } = await bucket.list(prefixo, { limit: 1000 });
    if (error) throw new Error(`Falha ao listar ${prefixo || '(raiz)'} no Supabase.`);
    const objetos = [];
    for (const item of data) {
      const caminho = prefixo ? `${prefixo}/${item.name}` : item.name;
      if (item.id === null) objetos.push(...await listar(caminho));
      else objetos.push(caminho);
    }
    return objetos;
  }
  return {
    nome: `Supabase/${id}`,
    listar: () => listar(),
    async ler(caminho) {
      const { data, error } = await bucket.download(caminho);
      return error || !data ? null : Buffer.from(await data.arrayBuffer());
    },
    async tamanho(caminho) {
      const { data, error } = await bucket.info(caminho);
      return error ? null : (data.size ?? data.metadata?.size ?? null);
    },
    async gravar(caminho, bytes, tipo) {
      const { error } = await bucket.upload(caminho, bytes, { contentType: tipo, cacheControl: '3600', upsert: false });
      return !error;
    },
  };
}

function ladoR2(env) {
  const faltando = ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'].filter((n) => !env[n]);
  if (faltando.length) throw new Error(`Faltam no ambiente: ${faltando.join(', ')}.`);
  const Bucket = env.R2_BUCKET;
  const s3 = new S3Client({
    region: 'auto',
    endpoint: env.R2_ENDPOINT,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
  });
  return {
    nome: `R2/${Bucket}`,
    async listar() {
      const objetos = [];
      let ContinuationToken;
      do {
        const r = await s3.send(new ListObjectsV2Command({ Bucket, ContinuationToken }));
        objetos.push(...(r.Contents ?? []).map((o) => o.Key));
        ContinuationToken = r.IsTruncated ? r.NextContinuationToken : undefined;
      } while (ContinuationToken);
      return objetos;
    },
    async ler(caminho) {
      const r = await s3.send(new GetObjectCommand({ Bucket, Key: caminho })).catch(() => null);
      return r?.Body ? Buffer.from(await r.Body.transformToByteArray()) : null;
    },
    async tamanho(caminho) {
      const r = await s3.send(new HeadObjectCommand({ Bucket, Key: caminho })).catch(() => null);
      return r?.ContentLength ?? null;
    },
    async gravar(caminho, bytes, tipo) {
      const r = await s3.send(new PutObjectCommand({
        Bucket, Key: caminho, Body: bytes, ContentType: tipo, CacheControl: CACHE_DA_FOTO, IfNoneMatch: '*',
      })).catch(() => null);
      return r !== null;
    },
  };
}

/** Copia um objeto. Devolve o desfecho para o resumo. */
export async function copiarUm(caminho, origem, destino, confirmar) {
  const tipo = tipoDoCaminho(caminho);
  if (!tipo) return 'ignorado';
  const bytes = await origem.ler(caminho);
  if (!bytes) return 'falhou';
  if (await destino.tamanho(caminho) === bytes.length) return 'ja_existe';
  if (!confirmar) return 'copiaria';
  if (!await destino.gravar(caminho, bytes, tipo)) return 'falhou';
  const relido = await destino.ler(caminho);
  return relido && sha256(relido) === sha256(bytes) ? 'copiado' : 'divergente';
}

async function principal(argv, env) {
  const url = argumento(argv, '--url');
  const de = argumento(argv, '--de') ?? 'supabase';
  const confirmar = argv.includes('--confirmar');
  if (!url || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Informe --url e SUPABASE_SERVICE_ROLE_KEY no ambiente.');
  if (de !== 'supabase' && de !== 'r2') throw new Error('--de aceita supabase ou r2.');

  const supabase = ladoSupabase(url, env.SUPABASE_SERVICE_ROLE_KEY);
  const r2 = ladoR2(env);
  const [origem, destino] = de === 'supabase' ? [supabase, r2] : [r2, supabase];
  const caminhos = await origem.listar();
  console.log(`${caminhos.length} objeto(s) de ${origem.nome} para ${destino.nome}.${confirmar ? '' : ' Simulação: nada será gravado.'}`);

  const resumo = {};
  for (const caminho of caminhos) {
    const desfecho = await copiarUm(caminho, origem, destino, confirmar);
    resumo[desfecho] = (resumo[desfecho] ?? 0) + 1;
    if (desfecho !== 'ja_existe') console.log(`- ${caminho}: ${desfecho}`);
  }
  console.log('Resumo:', JSON.stringify(resumo));
  if (resumo.falhou || resumo.divergente) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve('scripts/copiar-fotos-entre-armazenamentos.mjs')) {
  principal(process.argv.slice(2), process.env).catch((erro) => {
    console.error(erro instanceof Error ? erro.message : 'Falha inesperada.');
    process.exitCode = 1;
  });
}
