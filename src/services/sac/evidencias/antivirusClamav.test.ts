import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { criarAntivirusClamav, interpretarRespostaDoClamd } from './antivirusClamav';

// Arquivo de teste padrão dos antivírus, montado por partes para não parecer amostra real no repositório.
const EICAR = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('');

/** Um clamd de mentira que fala o protocolo INSTREAM e acusa o EICAR. */
function clamdFalso(comportamento: 'normal' | 'lixo' | 'mudo'): Promise<{ porta: number; recebidos: Buffer[]; fechar: () => Promise<void> }> {
  const recebidos: Buffer[] = [];
  const servidor = net.createServer((socket) => {
    let acumulado = Buffer.alloc(0);
    socket.on('data', (parte: Buffer) => {
      acumulado = Buffer.concat([acumulado, parte]);
      if (comportamento === 'mudo') return;
      const cabecalho = Buffer.from('zINSTREAM\0');
      if (!acumulado.subarray(0, cabecalho.length).equals(cabecalho)) return;
      let pos = cabecalho.length;
      const corpo: Buffer[] = [];
      while (pos + 4 <= acumulado.length) {
        const tamanho = acumulado.readUInt32BE(pos);
        if (tamanho === 0) {
          const tudo = Buffer.concat(corpo);
          recebidos.push(tudo);
          if (comportamento === 'lixo') socket.end('INSTREAM size limit exceeded. ERROR\0');
          else socket.end(tudo.includes(Buffer.from('EICAR-STANDARD')) ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
          return;
        }
        if (pos + 4 + tamanho > acumulado.length) return;
        corpo.push(acumulado.subarray(pos + 4, pos + 4 + tamanho));
        pos += 4 + tamanho;
      }
    });
  });
  return new Promise((resolve) => servidor.listen(0, '127.0.0.1', () => resolve({
    porta: (servidor.address() as AddressInfo).port,
    recebidos,
    fechar: () => new Promise<void>((r) => servidor.close(() => r())),
  })));
}

let fechar: (() => Promise<void>) | null = null;
afterEach(async () => {
  await fechar?.();
  fechar = null;
});

describe('criarAntivirusClamav', () => {
  it('arquivo limpo: Limpo, e o clamd recebeu exatamente os bytes, em pedaços', async () => {
    const clamd = await clamdFalso('normal');
    fechar = clamd.fechar;
    const bytes = Buffer.alloc(200 * 1024, 7);
    expect(await criarAntivirusClamav({ host: '127.0.0.1', porta: clamd.porta, timeoutMs: 2_000 }).examinar(bytes)).toEqual({ _tag: 'Limpo' });
    expect(clamd.recebidos[0].equals(bytes)).toBe(true);
  });

  it('EICAR: Infectado', async () => {
    const clamd = await clamdFalso('normal');
    fechar = clamd.fechar;
    expect(await criarAntivirusClamav({ host: '127.0.0.1', porta: clamd.porta, timeoutMs: 2_000 }).examinar(Buffer.from(EICAR))).toEqual({ _tag: 'Infectado' });
  });

  it('scanner fora do ar, resposta de erro ou mudo: Indisponivel, nunca limpo', async () => {
    const fora = criarAntivirusClamav({ host: '127.0.0.1', porta: 1, timeoutMs: 1_000 });
    expect(await fora.examinar(Buffer.from('x'))).toEqual({ _tag: 'Indisponivel' });

    const lixo = await clamdFalso('lixo');
    expect(await criarAntivirusClamav({ host: '127.0.0.1', porta: lixo.porta, timeoutMs: 2_000 }).examinar(Buffer.from('x'))).toEqual({ _tag: 'Indisponivel' });
    await lixo.fechar();

    const mudo = await clamdFalso('mudo');
    fechar = mudo.fechar;
    expect(await criarAntivirusClamav({ host: '127.0.0.1', porta: mudo.porta, timeoutMs: 200 }).examinar(Buffer.from('x'))).toEqual({ _tag: 'Indisponivel' });
  });
});

describe('interpretarRespostaDoClamd', () => {
  it.each([
    ['stream: OK\0', 'Limpo'],
    ['stream: Win.Test.EICAR_HDB-1 FOUND\0', 'Infectado'],
    ['stream: OK FOUND', 'Infectado'],
    ['', 'Indisponivel'],
    ['OK', 'Indisponivel'],
    ['stream: Can\'t allocate memory ERROR', 'Indisponivel'],
  ])('%j → %s', (resposta, tag) => {
    expect(interpretarRespostaDoClamd(resposta)._tag).toBe(tag);
  });
});
