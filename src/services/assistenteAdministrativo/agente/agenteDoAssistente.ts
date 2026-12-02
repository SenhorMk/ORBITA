import { createGroq } from '@ai-sdk/groq';
import { generateText, hasToolCall, stepCountIs, tool, type LanguageModel } from 'ai';
import { z } from 'zod';

import { combinarProvedoresHaux } from '../../sac/provedoresHaux';
import { ferramentaDoModelo, paraFerramentaAssistente, type FerramentaAssistente, type TurnoAnterior } from '../contratoAssistenteOrbita';
import { aplicarTravaDeEstoqueRelativo, instrucoesDasFerramentas, MODELO_DO_ASSISTENTE } from '../selecionarFerramenta';
import type { LeiturasDoAgente } from './leiturasDoAgente';

/**
 * Agente de várias etapas: antes de decidir, o modelo pode CONSULTAR dados da
 * organização (pedidos, clientes, produtos, situações do Bling) para resolver
 * referências como "o pedido do Wagner" ou "o rapé de cravo". Ele termina
 * chamando `decidir` com UMA ferramenta do contrato de sempre; a partir daí,
 * prévia, assinatura, permissão e confirmação seguem exatamente o fluxo atual.
 *
 * O modelo continua sem executar nada: as leituras não alteram dados e a
 * decisão só prepara prévias. Os valores que vieram das leituras (números de
 * pedido, nomes, SKUs) são devolvidos como `contextoVerificado`, para as travas
 * aceitarem o que o PRÓPRIO servidor encontrou, e só isso, além do que a pessoa escreveu.
 */
export const MAXIMO_DE_ETAPAS = 6;

export type DecisaoDoAgente = { readonly ferramenta: FerramentaAssistente; readonly contextoVerificado: readonly string[] };

const INSTRUCOES_DO_AGENTE = [
  'Você é o Assistente ORBITA, um agente que trabalha pela pessoa.',
  'Antes de decidir, use as ferramentas de leitura quando a pessoa se referir a algo por descrição em vez do número ou nome exato:',
  'buscar_pedidos para "o pedido do Wagner", "o último pedido", "os pedidos de hoje"; buscar_produtos para produtos citados pelo nome popular;',
  'buscar_contatos para conferir clientes; situacoes_do_bling para saber as situações de pedido que existem.',
  'Use os resultados para preencher números, nomes e situações exatos. Nunca invente números de pedido, SKUs ou nomes.',
  'Se a leitura achar mais de um candidato e a pessoa não disse qual, use esclarecer com uma pergunta curta citando as opções.',
  'Termine SEMPRE chamando decidir exatamente uma vez, com a ferramenta final. Não escreva texto fora das ferramentas.',
].join(' ');

/** Coleta, das saídas das leituras, os valores que o servidor confirmou existir. */
function valoresVerificados(saida: unknown, acumulado: Set<string>) {
  if (Array.isArray(saida)) { for (const item of saida) valoresVerificados(item, acumulado); return; }
  if (saida && typeof saida === 'object') {
    for (const [chave, valor] of Object.entries(saida)) {
      if (['numero', 'cliente', 'nome', 'sku'].includes(chave) && typeof valor === 'string' && valor.trim()) acumulado.add(valor.trim());
      else if (typeof valor === 'object') valoresVerificados(valor, acumulado);
    }
    return;
  }
  if (typeof saida === 'string' && saida.trim()) acumulado.add(saida.trim());
}

export function ferramentasDoAgente(leituras: LeiturasDoAgente) {
  const seguro = <T>(ler: () => Promise<T>) => ler().catch(() => ({ erro: 'Leitura indisponível agora.' }));
  return {
    buscar_pedidos: tool({
      description: 'Busca até 10 pedidos de venda da organização (mais recentes primeiro). Campos vazios não filtram.',
      inputSchema: z.object({
        numero: z.string().describe('Número do pedido, ou vazio'),
        cliente: z.string().describe('Parte do nome do cliente, ou vazio'),
        situacao: z.string().describe('Situação atual, ex.: em aberto, atendido; ou vazio'),
      }),
      execute: filtro => seguro(() => leituras.buscarPedidos(filtro)),
    }),
    buscar_produtos: tool({
      description: 'Busca até 10 produtos ativos por parte do nome ou do SKU.',
      inputSchema: z.object({ texto: z.string().min(1).max(80) }),
      execute: ({ texto }) => seguro(() => leituras.buscarProdutos(texto)),
    }),
    buscar_contatos: tool({
      description: 'Busca até 5 contatos (clientes) por parte do nome. Devolve só os nomes.',
      inputSchema: z.object({ nome: z.string().min(1).max(80) }),
      execute: ({ nome }) => seguro(() => leituras.buscarContatos(nome)),
    }),
    situacoes_do_bling: tool({
      description: 'Lista os nomes das situações de pedido de venda que existem nesta conta do Bling.',
      inputSchema: z.object({}),
      execute: () => seguro(() => leituras.situacoes()),
    }),
    // Sem `execute`: chamar `decidir` encerra o laço e devolve a escolha ao servidor.
    decidir: tool({
      description: 'Decisão final: a ferramenta do ORBITA que atende a última mensagem, com os campos preenchidos.',
      inputSchema: z.object({ ferramenta: ferramentaDoModelo }),
    }),
  };
}

export interface OpcoesDoAgente {
  readonly pergunta: string;
  readonly hoje: string;
  readonly sinal: AbortSignal;
  readonly historico: readonly TurnoAnterior[];
  readonly leituras: LeiturasDoAgente;
  /** Injetável em teste; em produção, Groq com o modelo do assistente. */
  readonly modelo?: LanguageModel;
}

function modeloPadrao(): LanguageModel {
  const apiKey = process.env.GROQ_API_KEY || process.env.GROQ_AI_API_KEY;
  if (!apiKey) throw new Error('Groq indisponível.');
  return combinarProvedoresHaux({ provedor: 'groq', modelo: createGroq({ apiKey })(MODELO_DO_ASSISTENTE) }, undefined);
}

function chamarModelo(opcoes: OpcoesDoAgente) {
  return generateText({
    model: opcoes.modelo ?? modeloPadrao(),
    abortSignal: opcoes.sinal,
    maxRetries: 0,
    maxOutputTokens: 2500,
    tools: ferramentasDoAgente(opcoes.leituras),
    toolChoice: 'required',
    stopWhen: [hasToolCall('decidir'), stepCountIs(MAXIMO_DE_ETAPAS)],
    system: INSTRUCOES_DO_AGENTE + ' ' + instrucoesDasFerramentas(opcoes.hoje),
    messages: [
      ...opcoes.historico.flatMap(t => [{ role: 'user' as const, content: t.pergunta }, { role: 'assistant' as const, content: t.resposta || '(sem resposta)' }]),
      { role: 'user' as const, content: opcoes.pergunta },
    ],
  });
}

/** Roda o agente; `null` quando ele não chegou a uma decisão válida (o chamador usa o seletor de uma etapa). */
export async function executarAgente(opcoes: OpcoesDoAgente): Promise<DecisaoDoAgente | null> {
  // Resposta sem ferramenta, esquema recusado pelo provedor ou tempo esgotado: o seletor de uma etapa assume.
  const resultado = await chamarModelo(opcoes).catch(() => null);
  if (!resultado) return null;
  const verificados = new Set<string>();
  let decisao: unknown;
  for (const etapa of resultado.steps) {
    for (const r of etapa.toolResults) valoresVerificados(r.output, verificados);
    for (const chamada of etapa.toolCalls) if (chamada.toolName === 'decidir') decisao = chamada.input;
  }
  const parsed = z.object({ ferramenta: ferramentaDoModelo }).safeParse(decisao);
  if (!parsed.success) return null;
  try {
    const ferramenta = aplicarTravaDeEstoqueRelativo(paraFerramentaAssistente(parsed.data.ferramenta), opcoes.pergunta);
    return { ferramenta, contextoVerificado: [...verificados].slice(0, 60) };
  } catch {
    return null;
  }
}
