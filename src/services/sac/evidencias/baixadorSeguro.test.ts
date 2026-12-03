import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { baixarComPolitica, enderecoInterno, type PoliticaDeDownload } from './baixadorSeguro';

/**
 * Servidor local no lugar do Chatwoot. Ele roda em 127.0.0.1, então os testes
 * do caminho feliz liberam a rede privada (como o laboratório); os de SSRF a
 * deixam fechada e conferem que nenhuma requisição chegou.
 */
let servidor: http.Server;
let base: string;
let pedidos: string[] = [];

beforeAll(async () => {
  servidor = http.createServer((req, res) => {
    pedidos.push(req.url ?? '');
    const url = req.url ?? '';
    if (url === '/foto') {
      res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': '4' });
      res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    } else if (url === '/redireciona-aqui') {
      res.writeHead(302, { location: '/foto' }).end();
    } else if (url === '/redireciona-fora') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }).end();
    } else if (url === '/redireciona-localhost') {
      res.writeHead(302, { location: base.replace('127.0.0.1', 'localhost') + '/foto' }).end();
    } else if (url === '/laco') {
      res.writeHead(302, { location: '/laco' }).end();
    } else if (url === '/sumiu') {
      res.writeHead(404).end();
    } else if (url === '/expirou') {
      res.writeHead(410).end();
    } else if (url === '/erro') {
      res.writeHead(503).end();
    } else if (url === '/grande-declarado') {
      res.writeHead(200, { 'content-length': String(10 * 1024 * 1024) });
      res.end();
    } else if (url === '/grande-sem-tamanho') {
      res.writeHead(200, { 'transfer-encoding': 'chunked' });
      const pedaco = Buffer.alloc(64 * 1024, 1);
      let enviados = 0;
      const enviar = () => {
        while (enviados < 200) {
          enviados += 1;
          if (!res.write(pedaco)) return void res.once('drain', enviar);
        }
        res.end();
      };
      enviar();
    } else if (url === '/comprimido') {
      res.writeHead(200, { 'content-encoding': 'gzip' }).end(Buffer.from('xx'));
    } else if (url === '/lento') {
      setTimeout(() => res.writeHead(200).end('tarde'), 2_000);
    } else {
      res.writeHead(400).end();
    }
  });
  await new Promise<void>((resolve) => servidor.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => servidor.close(() => resolve())));
beforeEach(() => {
  pedidos = [];
});

const politica = (campos: Partial<PoliticaDeDownload> = {}): PoliticaDeDownload => ({
  origensPermitidas: new Set([base]),
  permitirRedePrivada: true,
  bytesMaximos: 5 * 1024 * 1024,
  timeoutMs: 1_000,
  saltosMaximos: 3,
  ...campos,
});

describe('baixarComPolitica: caminho feliz', () => {
  it('baixa da origem da conexão e segue redirecionamento dentro dela', async () => {
    expect(await baixarComPolitica(`${base}/foto`, politica())).toEqual({ _tag: 'Baixado', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) });
    expect(await baixarComPolitica(`${base}/redireciona-aqui`, politica())).toMatchObject({ _tag: 'Baixado' });
    expect(pedidos).toEqual(['/foto', '/redireciona-aqui', '/foto']);
  });
});

describe('baixarComPolitica: SSRF', () => {
  it('origem fora da lista: recusada sem nenhuma requisição', async () => {
    expect(await baixarComPolitica(`${base}/foto`, politica({ origensPermitidas: new Set(['https://chatwoot.exemplo.com']) })))
      .toEqual({ _tag: 'OrigemRecusada' });
    expect(pedidos).toEqual([]);
  });

  it('redirecionamento para o metadata da nuvem: recusado no salto, antes de conectar', async () => {
    expect(await baixarComPolitica(`${base}/redireciona-fora`, politica())).toEqual({ _tag: 'OrigemRecusada' });
    expect(pedidos).toEqual(['/redireciona-fora']);
  });

  it('IP literal interno com a rede privada fechada: recusado sem conectar', async () => {
    expect(await baixarComPolitica(`${base}/foto`, politica({ permitirRedePrivada: false }))).toEqual({ _tag: 'OrigemRecusada' });
    expect(pedidos).toEqual([]);
  });

  it('DNS rebinding: nome permitido que resolve para loopback é recusado na resolução usada para conectar', async () => {
    const pelonome = base.replace('127.0.0.1', 'localhost');
    expect(await baixarComPolitica(`${pelonome}/foto`, politica({ origensPermitidas: new Set([pelonome]), permitirRedePrivada: false })))
      .toEqual({ _tag: 'OrigemRecusada' });
    expect(pedidos).toEqual([]);
  });

  it('redirecionamento para outro host (mesmo que resolva igual) não está na lista: recusado', async () => {
    expect(await baixarComPolitica(`${base}/redireciona-localhost`, politica())).toEqual({ _tag: 'OrigemRecusada' });
    expect(pedidos).toEqual(['/redireciona-localhost']);
  });

  it('credencial na URL, esquema que não é http(s) e URL inválida: recusadas', async () => {
    const comCredencial = base.replace('http://', 'http://usuario:senha@');
    expect(await baixarComPolitica(`${comCredencial}/foto`, politica())).toEqual({ _tag: 'OrigemRecusada' });
    expect(await baixarComPolitica('file:///etc/passwd', politica())).toEqual({ _tag: 'OrigemRecusada' });
    expect(await baixarComPolitica('não é url', politica())).toEqual({ _tag: 'OrigemRecusada' });
    expect(pedidos).toEqual([]);
  });

  it('laço de redirecionamento: para no limite de saltos', async () => {
    expect(await baixarComPolitica(`${base}/laco`, politica())).toEqual({ _tag: 'OrigemRecusada' });
    expect(pedidos).toHaveLength(4);
  });
});

describe('baixarComPolitica: respostas', () => {
  it('404 e 410: link expirado; 503: transitória, volta à fila', async () => {
    expect(await baixarComPolitica(`${base}/sumiu`, politica())).toEqual({ _tag: 'Expirada' });
    expect(await baixarComPolitica(`${base}/expirou`, politica())).toEqual({ _tag: 'Expirada' });
    expect(await baixarComPolitica(`${base}/erro`, politica())).toEqual({ _tag: 'Transitoria' });
  });

  it('acima do limite, declarado ou não: grande demais, sem ler tudo', async () => {
    expect(await baixarComPolitica(`${base}/grande-declarado`, politica())).toEqual({ _tag: 'GrandeDemais' });
    expect(await baixarComPolitica(`${base}/grande-sem-tamanho`, politica())).toEqual({ _tag: 'GrandeDemais' });
  });

  it('corpo comprimido é recusado; prazo vencido é transitório', async () => {
    expect(await baixarComPolitica(`${base}/comprimido`, politica())).toEqual({ _tag: 'OrigemRecusada' });
    expect(await baixarComPolitica(`${base}/lento`, politica({ timeoutMs: 200 }))).toEqual({ _tag: 'Transitoria' });
  });
});

describe('enderecoInterno', () => {
  it.each([
    ['127.0.0.1', true], ['10.1.2.3', true], ['172.20.0.1', true], ['192.168.0.10', true], ['169.254.169.254', true],
    ['100.64.0.1', true], ['0.0.0.0', true], ['::1', true], ['fe80::1', true], ['fd00::1', true], ['::ffff:127.0.0.1', true],
    ['::ffff:10.0.0.1', true], ['nao-e-ip', true],
    ['8.8.8.8', false], ['1.1.1.1', false], ['2606:4700:4700::1111', false], ['::ffff:8.8.8.8', false],
  ])('%s → %s', (endereco, interno) => {
    expect(enderecoInterno(endereco)).toBe(interno);
  });
});
