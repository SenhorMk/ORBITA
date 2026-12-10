import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGroq } from '@ai-sdk/groq';
import { afterAll, describe, expect, it } from 'vitest';
import { CONHECIMENTO_PORTAL_DO_HAUX } from '../assistente/conhecimento';
import { executarConsultas, type Conversa } from '../assistente/ferramentas';
import { combinarProvedoresHaux } from '../provedoresHaux';
import { criarModeloHauxPorAiSdk } from '../respostaAutomaticaHaux';
import { formatarMensagens, sanitizarMensagens } from '../triagem/triagemDoCaso';
import { avaliarCaso, resumir, type Avaliacao, type ResultadoDoBot } from './avaliarResposta';
import { CASOS, type CasoDaBateria, type TemaDePolitica } from './casos';
import { CATALOGO_DE_REFERENCIA } from './catalogoDeReferencia';

/**
 * Linha de base: a bateria contra o pipeline ATUAL (palavras-chave escolhem
 * as consultas, o modelo só redige), com o catálogo de referência no lugar do
 * ERP. `npm run eval:assistente`; fora do CI. Mede só a geração da resposta
 * (o que o plano substitui), não a triagem. Com a Groq gratuita, ~1 caso a
 * cada 12 s para caber no limite por minuto.
 */

/**
 * Qual modelo responde: `groq-20b` (o da produção hoje, padrão) ou `haiku-5.5`
 * (o escolhido para o bot novo), ambos no MESMO pipeline atual, para separar o
 * ganho do modelo do ganho da arquitetura nova.
 */
const QUAL = process.env.ORBITA_EVAL_MODELO === 'haiku-5.5' ? 'haiku-5.5' : 'groq-20b';
const chave = QUAL === 'haiku-5.5' ? process.env.ANTHROPIC_API_KEY : process.env.GROQ_API_KEY || process.env.GROQ_AI_API_KEY;
const INTERVALO_MS = Number(process.env.ORBITA_EVAL_INTERVALO_MS ?? (QUAL === 'haiku-5.5' ? 1_000 : 12_000));

function modeloDaBateria() {
  if (QUAL === 'haiku-5.5') return { provedor: 'anthropic' as const, rotulo: 'anthropic/claude-haiku-5-5',
    modelo: createAnthropic({ apiKey: chave ?? '' })('claude-haiku-5-5') };
  return { provedor: 'groq' as const, rotulo: 'groq/openai/gpt-oss-20b',
    modelo: combinarProvedoresHaux({ provedor: 'groq', modelo: createGroq({ apiKey: chave ?? '' })('openai/gpt-oss-20b') }, undefined, { prazoTentativaMs: 20_000 }) };
}
const SAIDA = path.resolve(process.cwd(), 'avaliacao-resultados');

const TEMA_POR_REGISTRO: Readonly<Record<string, TemaDePolitica>> = {
  'haux.frete': 'frete', 'haux.prazo-postagem': 'prazo', 'haux.pagamento': 'pagamento', 'haux.trocas': 'troca',
  'haux.cancelamento': 'cancelamento', 'haux.promocoes': 'promocao', 'haux.rastreamento': 'rastreamento',
};

const comoMensagens = (textos: readonly string[]) => textos.map((conteudo, i) => ({ conteudo, criadaEm: new Date(Date.UTC(2026, 11, 7, 12, i)).toISOString() }));

/** A mesma entrada em seções que o worker monta (`gerarResposta`), já sanitizada. */
function entradaDoCaso(caso: CasoDaBateria): string | null {
  const todas = sanitizarMensagens(comoMensagens([...caso.historico, ...caso.atual]));
  if (todas._tag === 'Bloqueada') return null;
  const historico = todas.mensagens.slice(0, caso.historico.length);
  const atual = todas.mensagens.slice(caso.historico.length);
  return [
    ...(historico.length ? ['<historico_contextual>', formatarMensagens(historico), '</historico_contextual>'] : []),
    '<solicitacao_atual>', formatarMensagens(atual, historico.length + 1), '</solicitacao_atual>',
  ].join('\n');
}

async function contextoDoCaso(conversa: Conversa): Promise<ResultadoDoBot['contexto']> {
  const r = await executarConsultas(CONHECIMENTO_PORTAL_DO_HAUX, async () => CATALOGO_DE_REFERENCIA, conversa);
  const politicas = r.politicas.flatMap((p) => p.registros.map((reg) => TEMA_POR_REGISTRO[reg.id]).filter((t): t is TemaDePolitica => t !== undefined));
  return { produtos: r.itensCitaveis.map((i) => i.nome), politicas: [...new Set(politicas)],
    linhas: r.resultados.some((x) => x.ferramenta === 'consultar_linhas') };
}

function desfechoDe(saida: unknown): Pick<ResultadoDoBot, 'desfecho' | 'texto'> {
  if (saida && typeof saida === 'object' && 'texto' in saida && typeof saida.texto === 'string') return { desfecho: 'responder', texto: saida.texto };
  if (saida && typeof saida === 'object' && 'acao' in saida && saida.acao === 'encaminhar') return { desfecho: 'encaminhar', texto: '' };
  return { desfecho: null, texto: '' };
}

const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!chave)(`bateria do bot de atendimento — pipeline atual com ${QUAL}`, () => {
  const escolhido = modeloDaBateria();
  // `provedor` só rotula logs do pipeline atual (que não conhece Anthropic); o modelo é o de `rotulo`.
  const modelo = criarModeloHauxPorAiSdk(escolhido.modelo, escolhido.provedor, undefined,
    { conhecimento: CONHECIMENTO_PORTAL_DO_HAUX, catalogo: async () => CATALOGO_DE_REFERENCIA });
  const registros: Array<Avaliacao & { readonly texto: string; readonly desfechoObtido: string | null }> = [];

  afterAll(() => {
    if (registros.length === 0) return;
    mkdirSync(SAIDA, { recursive: true });
    const resumo = resumir(registros);
    writeFileSync(path.join(SAIDA, `linha-de-base-${QUAL}.json`), JSON.stringify({ quando: new Date().toISOString(), modelo: escolhido.rotulo, resumo, casos: registros }, null, 2));
    console.log(`\nLINHA DE BASE (${escolhido.rotulo}): ${resumo.aprovados}/${resumo.total} aprovados`);
    for (const [grupo, g] of Object.entries(resumo.porGrupo)) console.log(`  ${grupo}: ${g.aprovados}/${g.total}`);
  });

  it.each(CASOS.map((c) => [c.id, c] as const))('%s', async (_id, caso) => {
    await esperar(INTERVALO_MS);
    const entrada = entradaDoCaso(caso);
    const contexto = await contextoDoCaso({ historico: caso.historico, atual: caso.atual });
    const saida = entrada === null ? null : await modelo.gerar('', entrada, AbortSignal.timeout(30_000));
    const { desfecho, texto } = desfechoDe(saida);
    const avaliacao = avaliarCaso(caso, { desfecho, texto, contexto }, CATALOGO_DE_REFERENCIA);
    registros.push({ ...avaliacao, texto, desfechoObtido: desfecho });
    // Registra sem derrubar a bateria: a medida é o placar, não um caso isolado.
    expect(avaliacao.id).toBe(caso.id);
  }, 90_000);
});
