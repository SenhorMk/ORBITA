import net from 'node:net';
import { spawnSync } from 'node:child_process';

/**
 * MSG-016. Sobe o ClamAV oficial fixado num container descartável, espera o
 * clamd responder e roda a prova do adaptador contra ele: o arquivo de teste
 * EICAR é acusado, uma foto limpa passa. Ao final apaga o container.
 * Fora do `npm test` e do CI: exige Docker e baixa as assinaturas (minutos).
 */
const IMAGEM = 'clamav/clamav:1.4.3@sha256:75fb5fd95fcbe1d7e6d240c369c1572b686ee2c95949d1042b5148de8eddebb4';
const CONTAINER = 'orbita-clamav-prova';
const PORTA = 3311;

const docker = (args) => spawnSync('docker', args, { encoding: 'utf8' });

function ping() {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: PORTA });
    let resposta = '';
    socket.setTimeout(2_000, () => { socket.destroy(); resolve(false); });
    socket.on('error', () => resolve(false));
    socket.on('connect', () => socket.write('zPING\0'));
    socket.on('data', (d) => { resposta += d.toString(); });
    socket.on('end', () => resolve(resposta.startsWith('PONG')));
  });
}

async function esperarClamd(limiteMs) {
  const fim = Date.now() + limiteMs;
  while (Date.now() < fim) {
    if (await ping()) return true;
    await new Promise((r) => { setTimeout(r, 5_000); });
  }
  return false;
}

let codigo = 1;
try {
  docker(['rm', '-f', CONTAINER]);
  const subiu = docker(['run', '-d', '--name', CONTAINER, '-p', `127.0.0.1:${PORTA}:3310`, IMAGEM]);
  if (subiu.status !== 0) throw new Error(`O ClamAV não subiu: ${String(subiu.stderr).slice(-300)}`);
  if (!(await esperarClamd(15 * 60_000))) throw new Error(`O clamd não respondeu: ${String(docker(['logs', '--tail', '20', CONTAINER]).stdout).slice(-800)}`);
  const versao = docker(['exec', CONTAINER, 'clamscan', '--version']).stdout.trim();
  const prova = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.clamav.config.ts'], {
    encoding: 'utf8',
    stdio: 'inherit',
    env: { ...process.env, CLAMAV_REAL_PORT: String(PORTA) },
  });
  codigo = prova.status ?? 1;
  if (codigo === 0) console.log(`[clamav] prova do MSG-016 contra ${versao}: EICAR acusado, foto limpa aceita, scanner fora do ar indisponível`);
} catch (erro) {
  console.error(`[clamav] ${erro instanceof Error ? erro.message : 'falha inesperada'}`);
} finally {
  docker(['rm', '-f', CONTAINER]);
}
process.exitCode = codigo;
