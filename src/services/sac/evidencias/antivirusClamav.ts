import net from 'node:net';

/**
 * Antivírus da evidência (MSG-016). O veredito é tipado e só `Limpo` deixa a
 * foto seguir; scanner fora do ar, resposta estranha ou prazo vencido são
 * `Indisponivel`, nunca limpo por omissão.
 */
export type VereditoDoAntivirus =
  | { readonly _tag: 'Limpo' }
  | { readonly _tag: 'Infectado' }
  | { readonly _tag: 'Indisponivel' };

export interface Antivirus {
  examinar(bytes: Buffer): Promise<VereditoDoAntivirus>;
}

const PEDACO = 64 * 1024;

/** Interpreta a resposta do clamd ao INSTREAM. Qualquer coisa fora do formato conhecido é indisponível. */
export function interpretarRespostaDoClamd(resposta: string): VereditoDoAntivirus {
  const texto = resposta.replace(/\0+$/u, '').trim();
  if (/^stream: OK$/u.test(texto)) return { _tag: 'Limpo' };
  if (/^stream: .+ FOUND$/u.test(texto)) return { _tag: 'Infectado' };
  return { _tag: 'Indisponivel' };
}

/**
 * clamd pelo protocolo INSTREAM em TCP: `zINSTREAM\0`, pedaços com o tamanho em
 * 4 bytes big-endian e um pedaço vazio no fim. Sem biblioteca: o protocolo é
 * pequeno e assim nenhum arquivo temporário toca o disco.
 */
export function criarAntivirusClamav(opcoes: { readonly host: string; readonly porta: number; readonly timeoutMs: number }): Antivirus {
  return {
    examinar(bytes) {
      return new Promise((resolve) => {
        const respostas: Buffer[] = [];
        let decidido = false;
        const decidir = (veredito: VereditoDoAntivirus) => {
          if (decidido) return;
          decidido = true;
          socket.destroy();
          resolve(veredito);
        };
        const socket = net.createConnection({ host: opcoes.host, port: opcoes.porta });
        socket.setTimeout(opcoes.timeoutMs, () => decidir({ _tag: 'Indisponivel' }));
        socket.on('error', () => decidir({ _tag: 'Indisponivel' }));
        socket.on('data', (parte: Buffer) => respostas.push(parte));
        socket.on('end', () => decidir(interpretarRespostaDoClamd(Buffer.concat(respostas).toString('utf8'))));
        socket.on('connect', () => {
          socket.write('zINSTREAM\0');
          for (let inicio = 0; inicio < bytes.length; inicio += PEDACO) {
            const pedaco = bytes.subarray(inicio, inicio + PEDACO);
            const tamanho = Buffer.alloc(4);
            tamanho.writeUInt32BE(pedaco.length);
            socket.write(tamanho);
            socket.write(pedaco);
          }
          socket.write(Buffer.alloc(4));
        });
      });
    },
  };
}
