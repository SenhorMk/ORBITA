import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

/**
 * Download da foto com as defesas contra SSRF do MSG-016.
 *
 * - Cada salto (a URL inicial e cada redirecionamento) tem de ter a origem
 *   exata (esquema, host e porta) numa lista fechada: a instância Chatwoot da
 *   conexão e as origens de storage configuradas para ela. Nunca uma URL
 *   arbitrária vinda do payload.
 * - O endereço é conferido na mesma resolução usada para conectar (o `lookup`
 *   do socket), então um DNS que muda entre a conferência e a conexão (DNS
 *   rebinding) não leva a rede interna. Endereço privado, loopback, link-local
 *   e afins são recusados, salvo quando a política libera a rede privada (só o
 *   laboratório local, onde o Chatwoot roda em 127.0.0.1).
 * - Nenhum cabeçalho de credencial ou cookie sai; corpo comprimido é recusado.
 * - O corpo é cortado no limite, com ou sem `Content-Length`.
 */
export interface PoliticaDeDownload {
  readonly origensPermitidas: ReadonlySet<string>;
  readonly permitirRedePrivada: boolean;
  readonly bytesMaximos: number;
  readonly timeoutMs: number;
  readonly saltosMaximos: number;
}

export type ResultadoDoDownload =
  | { readonly _tag: 'Baixado'; readonly bytes: Buffer }
  | { readonly _tag: 'OrigemRecusada' }
  | { readonly _tag: 'Expirada' }
  | { readonly _tag: 'GrandeDemais' }
  | { readonly _tag: 'Transitoria' };

const BLOQUEADOS = new net.BlockList();
for (const [rede, prefixo] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) BLOQUEADOS.addSubnet(rede, prefixo, 'ipv4');
for (const [rede, prefixo] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) BLOQUEADOS.addSubnet(rede, prefixo, 'ipv6');

/** `true` quando o endereço não é da internet pública. IPv4 mapeado em IPv6 é conferido como IPv4. */
export function enderecoInterno(endereco: string): boolean {
  const mapeado = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/iu.exec(endereco);
  if (mapeado) return BLOQUEADOS.check(mapeado[1], 'ipv4');
  const familia = net.isIP(endereco);
  if (familia === 0) return true;
  return BLOQUEADOS.check(endereco, familia === 4 ? 'ipv4' : 'ipv6');
}

/** A origem normalizada (`https://host:porta`), ou `null` se não for http(s) sem credencial. */
export function origemDe(url: URL): string | null {
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
  return url.origin;
}

class Recusa extends Error {
  constructor(readonly resultado: Exclude<ResultadoDoDownload, { _tag: 'Baixado' }>) {
    super(resultado._tag);
  }
}

function lookupConferido(permitirRedePrivada: boolean): net.LookupFunction {
  return (host, opcoes, callback) => {
    dns.lookup(host, { ...opcoes, all: true, verbatim: true }, (erro, enderecos) => {
      if (erro) return callback(erro, '', 0);
      const lista = enderecos as dns.LookupAddress[];
      if (lista.length === 0 || (!permitirRedePrivada && lista.some((e) => enderecoInterno(e.address)))) {
        return callback(Object.assign(new Error('endereco recusado'), { code: 'ORBITA_ENDERECO_RECUSADO' }), '', 0);
      }
      const [primeiro] = lista;
      if (opcoes.all) return callback(null, lista);
      return callback(null, primeiro.address, primeiro.family);
    });
  };
}

interface RespostaDoSalto {
  readonly status: number;
  readonly local: string | null;
  readonly corpo: Buffer | null;
}

function umSalto(url: URL, politica: PoliticaDeDownload, sinal: AbortSignal): Promise<RespostaDoSalto> {
  return new Promise((resolve, reject) => {
    const literal = net.isIP(url.hostname.replace(/^\[|\]$/gu, ''));
    if (literal !== 0 && !politica.permitirRedePrivada && enderecoInterno(url.hostname.replace(/^\[|\]$/gu, ''))) {
      reject(new Recusa({ _tag: 'OrigemRecusada' }));
      return;
    }
    const cliente = url.protocol === 'https:' ? https : http;
    const pedido = cliente.request(url, {
      method: 'GET',
      headers: { accept: 'image/jpeg, image/png, image/webp', 'accept-encoding': 'identity', 'user-agent': 'orbita-evidencias/1' },
      lookup: lookupConferido(politica.permitirRedePrivada),
      signal: sinal,
      agent: false,
    }, (resposta) => {
      const status = resposta.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        resposta.resume();
        resolve({ status, local: resposta.headers.location ?? null, corpo: null });
        return;
      }
      if (status !== 200) {
        resposta.resume();
        resolve({ status, local: null, corpo: null });
        return;
      }
      const codificacao = resposta.headers['content-encoding'];
      if (codificacao && codificacao !== 'identity') {
        resposta.destroy();
        reject(new Recusa({ _tag: 'OrigemRecusada' }));
        return;
      }
      const declarado = Number(resposta.headers['content-length'] ?? Number.NaN);
      if (Number.isFinite(declarado) && declarado > politica.bytesMaximos) {
        resposta.destroy();
        reject(new Recusa({ _tag: 'GrandeDemais' }));
        return;
      }
      const partes: Buffer[] = [];
      let total = 0;
      resposta.on('data', (parte: Buffer) => {
        total += parte.length;
        if (total > politica.bytesMaximos) {
          resposta.destroy();
          reject(new Recusa({ _tag: 'GrandeDemais' }));
          return;
        }
        partes.push(parte);
      });
      resposta.on('end', () => resolve({ status, local: null, corpo: Buffer.concat(partes) }));
      resposta.on('error', reject);
    });
    pedido.on('error', (erro: NodeJS.ErrnoException) => {
      reject(erro.code === 'ORBITA_ENDERECO_RECUSADO' ? new Recusa({ _tag: 'OrigemRecusada' }) : erro);
    });
    pedido.end();
  });
}

/** Baixa a foto seguindo no máximo `saltosMaximos` redirecionamentos, todos dentro da política. */
export async function baixarComPolitica(urlInicial: string, politica: PoliticaDeDownload): Promise<ResultadoDoDownload> {
  const sinal = AbortSignal.timeout(politica.timeoutMs);
  let atual: URL;
  try {
    atual = new URL(urlInicial);
  } catch {
    return { _tag: 'OrigemRecusada' };
  }
  try {
    for (let salto = 0; salto <= politica.saltosMaximos; salto += 1) {
      const origem = origemDe(atual);
      if (origem === null || !politica.origensPermitidas.has(origem)) return { _tag: 'OrigemRecusada' };
      const resposta = await umSalto(atual, politica, sinal);
      if (resposta.corpo !== null) return { _tag: 'Baixado', bytes: resposta.corpo };
      if (resposta.status >= 300 && resposta.status < 400) {
        const proxima = resposta.local === null ? null : URL.parse(resposta.local, atual);
        if (proxima === null) return { _tag: 'OrigemRecusada' };
        atual = proxima;
        continue;
      }
      if ([401, 403, 404, 410].includes(resposta.status)) return { _tag: 'Expirada' };
      if (resposta.status === 408 || resposta.status === 429 || resposta.status >= 500) return { _tag: 'Transitoria' };
      return { _tag: 'OrigemRecusada' };
    }
    return { _tag: 'OrigemRecusada' };
  } catch (erro: unknown) {
    if (erro instanceof Recusa) return erro.resultado;
    return { _tag: 'Transitoria' };
  }
}
