import { describe, expect, it, vi } from 'vitest';

import type { PortaDoConsumidorEvidencias } from './consumidorEvidencias';
import { executarWorkerEvidencias, lerConfiguracaoDoWorkerEvidencias, lerOrigensExtras } from './workerEvidencias';

describe('lerConfiguracaoDoWorkerEvidencias', () => {
  it('desligado por padrão, sem exigir nada', () => {
    expect(lerConfiguracaoDoWorkerEvidencias({})).toMatchObject({ ligado: false, dependencias: null });
  });

  it('ligado sem antivírus: recusa subir (não existe modo sem scanner)', () => {
    expect(() => lerConfiguracaoDoWorkerEvidencias({ SAC_EVIDENCIAS_WORKER_ENABLED: 'true' })).toThrow(/CLAMAV_HOST/u);
  });

  it('ligado com antivírus: dependências prontas e lease cobre os três prazos', () => {
    const c = lerConfiguracaoDoWorkerEvidencias({ SAC_EVIDENCIAS_WORKER_ENABLED: 'true', SAC_EVIDENCIAS_CLAMAV_HOST: 'clamav', SAC_EVIDENCIAS_LEASE_SECONDS: '30' });
    expect(c.ligado).toBe(true);
    expect(c.dependencias).not.toBeNull();
    expect(c.leaseSegundos).toBeGreaterThanOrEqual(60);
  });

  it('origens extras: só origens, sem caminho nem credencial', () => {
    expect(lerOrigensExtras('https://bucket.s3.amazonaws.com, http://127.0.0.1:9000')).toEqual(new Set(['https://bucket.s3.amazonaws.com', 'http://127.0.0.1:9000']));
    expect(() => lerOrigensExtras('https://bucket.s3.amazonaws.com/pasta')).toThrow();
    expect(() => lerOrigensExtras('https://u:s@bucket.exemplo')).toThrow();
    expect(() => lerOrigensExtras('ftp://bucket.exemplo')).toThrow();
  });
});

describe('executarWorkerEvidencias', () => {
  it('desligado: retorna sem reivindicar nada', async () => {
    const porta = { reivindicar: vi.fn() } as unknown as PortaDoConsumidorEvidencias;
    await executarWorkerEvidencias(porta, lerConfiguracaoDoWorkerEvidencias({}), new AbortController().signal);
    expect(porta.reivindicar).not.toHaveBeenCalled();
  });
});
