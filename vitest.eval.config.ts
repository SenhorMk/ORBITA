import { defineConfig, loadEnv } from 'vite';
import path from 'path';

/**
 * Bateria contra a Groq REAL (`npm run eval:assistente`). Fica fora do `npm test`
 * e do CI: gasta cota e depende de rede. A chave vem do ambiente ou do
 * `.env.local` (ignorado pelo git); nunca é impressa.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    test: {
      include: ['src/**/*.eval.test.ts'],
      testTimeout: 90_000,
      fileParallelism: false,
      env: {
        ORBITA_EVAL_GROQ: '1',
        ...(env.GROQ_API_KEY ? { GROQ_API_KEY: env.GROQ_API_KEY } : {}),
        ...(env.GROQ_AI_API_KEY ? { GROQ_AI_API_KEY: env.GROQ_AI_API_KEY } : {}),
        ...(env.ANTHROPIC_API_KEY ? { ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY } : {}),
        ...(env.ORBITA_EVAL_MODELO ? { ORBITA_EVAL_MODELO: env.ORBITA_EVAL_MODELO } : {}),
      },
    },
    resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  };
});
