import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

import type { VereditoDoAntivirus } from './antivirusClamav';
import type { ResultadoDoDownload } from './baixadorSeguro';
import { conferirImagem } from './imagemDaEvidencia';
import { caminhoDaCopia, esperaDaTentativa, processarEvidencia, type DependenciasDoProcesso } from './processarEvidencia';

const ORG = '22222222-2222-4222-8222-222222222222';
const EVIDENCIA = { evidenciaId: '33333333-3333-4333-8333-333333333333', organizacaoId: ORG, origemUrl: 'https://chatwoot.exemplo/f.jpg', tentativas: 1 };

async function jpeg(): Promise<Buffer> {
  return sharp({ create: { width: 20, height: 10, channels: 3, background: { r: 1, g: 2, b: 3 } } }).jpeg().toBuffer();
}

function deps(download: ResultadoDoDownload, veredito: VereditoDoAntivirus = { _tag: 'Limpo' }, guardou = true) {
  const d = {
    baixar: vi.fn(async () => download),
    antivirus: { examinar: vi.fn(async () => veredito) },
    conferir: vi.fn(conferirImagem),
    guardar: vi.fn<DependenciasDoProcesso['guardar']>(async () => guardou),
  };
  return d satisfies DependenciasDoProcesso;
}

describe('processarEvidencia', () => {
  it('foto válida: baixa, antivírus, confere e grava a cópia no caminho da evidência', async () => {
    const d = deps({ _tag: 'Baixado', bytes: await jpeg() });
    const desfecho = await processarEvidencia(EVIDENCIA, d);
    expect(desfecho).toMatchObject({ _tag: 'Limpa', mime: 'image/jpeg', largura: 20, altura: 10, caminho: `${ORG}/${EVIDENCIA.evidenciaId}.webp` });
    expect(d.guardar).toHaveBeenCalledWith(caminhoDaCopia(ORG, EVIDENCIA.evidenciaId), expect.any(Buffer));
  });

  it('o antivírus vem antes de qualquer decodificador; infectado não é decodificado nem gravado', async () => {
    const d = deps({ _tag: 'Baixado', bytes: await jpeg() }, { _tag: 'Infectado' });
    expect(await processarEvidencia(EVIDENCIA, d)).toMatchObject({ _tag: 'Rejeitada', motivo: 'malicioso', mime: 'image/jpeg' });
    expect(d.conferir).not.toHaveBeenCalled();
    expect(d.guardar).not.toHaveBeenCalled();
  });

  it('bytes que não são imagem: recusados sem gastar o antivírus', async () => {
    const d = deps({ _tag: 'Baixado', bytes: Buffer.from('PK\u0003\u0004zip') });
    expect(await processarEvidencia(EVIDENCIA, d)).toMatchObject({ _tag: 'Rejeitada', motivo: 'formato_invalido', mime: null });
    expect(d.antivirus.examinar).not.toHaveBeenCalled();
  });

  it.each([
    [{ _tag: 'OrigemRecusada' } as const, 'origem_recusada'],
    [{ _tag: 'Expirada' } as const, 'url_expirada'],
    [{ _tag: 'GrandeDemais' } as const, 'grande_demais'],
  ])('download %j: rejeitada por %s, sem antivírus', async (download, motivo) => {
    const d = deps(download);
    expect(await processarEvidencia(EVIDENCIA, d)).toMatchObject({ _tag: 'Rejeitada', motivo, sha256: null });
    expect(d.antivirus.examinar).not.toHaveBeenCalled();
  });

  it('rede, scanner ou Storage fora do ar: falha que volta à fila com espera crescente, nunca limpa', async () => {
    expect(await processarEvidencia(EVIDENCIA, deps({ _tag: 'Transitoria' }))).toEqual({ _tag: 'Falha', etapa: 'download', repetirEmSegundos: 60 });
    expect(await processarEvidencia({ ...EVIDENCIA, tentativas: 3 }, deps({ _tag: 'Baixado', bytes: await jpeg() }, { _tag: 'Indisponivel' })))
      .toEqual({ _tag: 'Falha', etapa: 'antivirus', repetirEmSegundos: 240 });
    expect(await processarEvidencia(EVIDENCIA, deps({ _tag: 'Baixado', bytes: await jpeg() }, { _tag: 'Limpo' }, false)))
      .toMatchObject({ _tag: 'Falha', etapa: 'armazenamento' });
  });

  it('repetir depois de uma queda grava no mesmo caminho: um objeto só', async () => {
    const bytes = await jpeg();
    const primeira = deps({ _tag: 'Baixado', bytes });
    const segunda = deps({ _tag: 'Baixado', bytes });
    await processarEvidencia(EVIDENCIA, primeira);
    await processarEvidencia({ ...EVIDENCIA, tentativas: 2 }, segunda);
    expect(primeira.guardar.mock.calls[0][0]).toBe(segunda.guardar.mock.calls[0][0]);
  });

  it('espera por tentativa: 1, 2, 4 minutos, no máximo 1 hora', () => {
    expect([1, 2, 3, 10].map(esperaDaTentativa)).toEqual([60, 120, 240, 3600]);
  });
});
