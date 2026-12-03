import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { criarAntivirusClamav } from './antivirusClamav';

/**
 * Prova contra o clamd real (`npm run test:clamav`). O EICAR é o arquivo de
 * teste padrão: inofensivo, e todo antivírus o acusa. Montado por partes para
 * não parecer amostra real no repositório.
 */
const EICAR = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('');
const porta = Number(process.env.CLAMAV_REAL_PORT);
const antivirus = criarAntivirusClamav({ host: '127.0.0.1', porta, timeoutMs: 30_000 });

describe('ClamAV real', () => {
  it('EICAR: Infectado', async () => {
    expect(await antivirus.examinar(Buffer.from(EICAR))).toEqual({ _tag: 'Infectado' });
  });

  it('EICAR depois de um JPEG não é acusado: a assinatura de teste só vale no início do arquivo (especificação do EICAR)', async () => {
    // Medido no ClamAV 1.4.3 real. Não é brecha aqui: o que vem depois da imagem
    // nunca chega ao Storage, porque a cópia é recodificada
    // (`imagemDaEvidencia.test.ts`, "ZIP anexado depois do JPEG").
    const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 1, g: 1, b: 1 } } }).jpeg().toBuffer();
    expect(await antivirus.examinar(Buffer.concat([jpeg, Buffer.from(EICAR)]))).toEqual({ _tag: 'Limpo' });
  });

  it('foto limpa de 2 MB, em vários pedaços: Limpo', async () => {
    const foto = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: 0, g: 0, b: 0 }, noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer();
    expect(foto.length).toBeGreaterThan(1024 * 1024);
    expect(await antivirus.examinar(foto)).toEqual({ _tag: 'Limpo' });
  });

  it('porta errada: Indisponivel, nunca limpo', async () => {
    expect(await criarAntivirusClamav({ host: '127.0.0.1', porta: porta + 1, timeoutMs: 2_000 }).examinar(Buffer.from('x'))).toEqual({ _tag: 'Indisponivel' });
  });
});
