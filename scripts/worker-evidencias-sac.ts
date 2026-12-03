/**
 * Processo do worker de evidências (MSG-016): `npm run worker:evidencias`.
 * Separado do Next, sem rota. Ver docs/operations/msg-016-runbook.md.
 */
import { createClient } from '@supabase/supabase-js';
import { criarPortaDoConsumidorEvidencias } from '../src/services/sac/evidencias/consumidorEvidenciasSupabase';
import { executarWorkerEvidencias, lerConfiguracaoDoWorkerEvidencias } from '../src/services/sac/evidencias/workerEvidencias';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !chave) {
  console.error('Worker de evidências: configuração do Supabase ausente.');
  process.exit(1);
}

const parada = new AbortController();
process.on('SIGINT', () => parada.abort());
process.on('SIGTERM', () => parada.abort());

const supabase = createClient(url, chave, { auth: { persistSession: false, autoRefreshToken: false } });
const configuracao = lerConfiguracaoDoWorkerEvidencias(process.env);

void executarWorkerEvidencias(criarPortaDoConsumidorEvidencias(supabase, configuracao.origensExtras), configuracao, parada.signal)
  .catch(() => {
    console.error('Worker de evidências: encerrado por falha.');
    process.exitCode = 1;
  });
