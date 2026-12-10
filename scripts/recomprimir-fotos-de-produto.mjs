import fs from 'node:fs';
import path from 'node:path';

import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';

import { lerConfiguracaoDesejada } from './storage-bucket-produto-imagens.mjs';

/**
 * Recomprime, no lugar, as fotos de produto já guardadas no bucket
 * `produto-imagens` (plano de otimização, T03).
 *
 * As fotos enviadas antes da compressão no navegador (PR #205) têm em média
 * 1,47 MB. Este script reduz cada uma para no máximo 1.280 px no lado maior,
 * **no mesmo caminho e no mesmo formato**: o banco guarda só o caminho, e o
 * Bling já confirmou esse caminho, então nada no banco nem no Bling muda.
 *
 * Seguro por desenho:
 * - sem `--confirmar` só mostra o que faria (nada é gravado);
 * - antes de sobrescrever, baixa o original para `--backup <pasta>` (obrigatório
 *   com `--confirmar`);
 * - só sobrescreve se o resultado ficar pelo menos 10% menor;
 * - nunca amplia, nunca troca o formato;
 * - PNG vira PNG com paleta quantizada (com perda leve, transparência mantida).
 *
 * ```powershell
 * $env:SUPABASE_SERVICE_ROLE_KEY = '<chave>'   # só no ambiente, nunca em argumento
 * node scripts/recomprimir-fotos-de-produto.mjs --url https://<ref>.supabase.co
 * node scripts/recomprimir-fotos-de-produto.mjs --url https://<ref>.supabase.co --confirmar --backup C:\backup-fotos
 * ```
 */

export const LADO_MAXIMO_PX = 1_280;
export const GANHO_MINIMO = 0.9;

/** Recomprime mantendo o formato do caminho. Devolve `null` se não valer a pena. */
export async function recomprimir(bytes, tipo) {
  let pipeline = sharp(bytes, { failOn: 'error' })
    .rotate()
    .resize({ width: LADO_MAXIMO_PX, height: LADO_MAXIMO_PX, fit: 'inside', withoutEnlargement: true });
  if (tipo === 'image/jpeg') pipeline = pipeline.jpeg({ quality: 85, mozjpeg: true });
  // PNG sem perda quase não encolhe (as fotos são recortes com transparência
  // perto de 1.254 px). Paleta quantizada mantém formato, caminho e
  // transparência e reduz cerca de 70%; o original fica no backup.
  else if (tipo === 'image/png') pipeline = pipeline.png({ palette: true, quality: 90, compressionLevel: 9 });
  else if (tipo === 'image/webp') pipeline = pipeline.webp({ quality: 85 });
  else return null;
  const saida = await pipeline.toBuffer();
  return saida.length <= bytes.length * GANHO_MINIMO ? saida : null;
}

const TIPO_POR_EXTENSAO = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

function argumento(argv, nome) {
  const i = argv.indexOf(nome);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** Todos os objetos do bucket, descendo pelas pastas `<org>/<produto>/`. */
async function listarObjetos(bucket, prefixo = '') {
  const { data, error } = await bucket.list(prefixo, { limit: 1000 });
  if (error) throw new Error(`Falha ao listar ${prefixo || '(raiz)'}.`);
  const objetos = [];
  for (const item of data) {
    const caminho = prefixo ? `${prefixo}/${item.name}` : item.name;
    if (item.id === null) objetos.push(...await listarObjetos(bucket, caminho));
    else objetos.push(caminho);
  }
  return objetos;
}

async function principal(argv, env) {
  const url = argumento(argv, '--url');
  const chave = env.SUPABASE_SERVICE_ROLE_KEY;
  const confirmar = argv.includes('--confirmar');
  const backup = argumento(argv, '--backup');
  if (!url || !chave) throw new Error('Informe --url e SUPABASE_SERVICE_ROLE_KEY no ambiente.');
  if (confirmar && !backup) throw new Error('--confirmar exige --backup <pasta> para guardar os originais.');

  const { id } = lerConfiguracaoDesejada();
  const bucket = createClient(url, chave, { auth: { persistSession: false } }).storage.from(id);
  const caminhos = await listarObjetos(bucket);
  let antes = 0;
  let depois = 0;
  console.log(`${caminhos.length} objeto(s) em ${id}.${confirmar ? '' : ' Simulação: nada será gravado.'}`);

  for (const caminho of caminhos) {
    const tipo = TIPO_POR_EXTENSAO[caminho.slice(caminho.lastIndexOf('.') + 1)];
    const { data, error } = await bucket.download(caminho);
    if (error || !data) { console.log(`- ${caminho}: download falhou, ignorado.`); continue; }
    const original = Buffer.from(await data.arrayBuffer());
    const novo = tipo ? await recomprimir(original, tipo).catch(() => null) : null;
    antes += original.length;
    depois += novo ? novo.length : original.length;
    if (!novo) { console.log(`- ${caminho}: ${Math.round(original.length / 1024)} KB, mantido.`); continue; }
    console.log(`- ${caminho}: ${Math.round(original.length / 1024)} KB → ${Math.round(novo.length / 1024)} KB`);
    if (!confirmar) continue;

    const destino = path.join(backup, caminho);
    fs.mkdirSync(path.dirname(destino), { recursive: true });
    fs.writeFileSync(destino, original);
    const gravado = await bucket.update(caminho, novo, { contentType: tipo, cacheControl: '3600', upsert: true });
    if (gravado.error) console.log(`  gravação falhou; o original continua no bucket e em ${destino}.`);
  }
  console.log(`Total: ${Math.round(antes / 1024)} KB → ${Math.round(depois / 1024)} KB.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve('scripts/recomprimir-fotos-de-produto.mjs')) {
  principal(process.argv.slice(2), process.env).catch((erro) => {
    console.error(erro instanceof Error ? erro.message : 'Falha inesperada.');
    process.exitCode = 1;
  });
}
