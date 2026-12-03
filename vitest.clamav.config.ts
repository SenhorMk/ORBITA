import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * Só a prova do antivírus do MSG-016, disparada por `npm run test:clamav` com o
 * ClamAV real de pé. Fora do `npm test` e do CI: exige Docker.
 */
export default defineConfig({
  test: {
    include: ['src/services/sac/evidencias/antivirusClamav.real.test.ts'],
    testTimeout: 60_000,
    pool: 'forks',
    fileParallelism: false,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
