import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import type { LanguageModel } from 'ai';

/**
 * Modelos que o cliente pode escolher para o próprio assistente.
 *
 * Cada organização traz a sua chave de API (cofre `credenciais_integracao`) e
 * escolhe um modelo desta lista. A lista é fechada de propósito: só entram
 * modelos testados com a bateria de avaliação e com saída estruturada
 * confiável. Preço em US$ por 1 milhão de tokens (entrada / saída), conferido
 * em 07/12/2026; serve só para a tela estimar o custo.
 */
export type ProvedorDeIa = 'anthropic' | 'google' | 'groq';

export interface ModeloDoCatalogo {
  readonly id: string;
  readonly provedor: ProvedorDeIa;
  /** Identificador enviado à API do provedor. */
  readonly modeloApi: string;
  readonly nome: string;
  readonly selo: 'recomendado' | 'economico' | 'avancado' | 'gratis_limitado';
  readonly precoEntrada: number;
  readonly precoSaida: number;
  readonly resumo: string;
}

export const CATALOGO_DE_MODELOS: readonly ModeloDoCatalogo[] = [
  { id: 'claude-haiku-5-5', provedor: 'anthropic', modeloApi: 'claude-haiku-5-5', nome: 'Claude Haiku 5.5',
    selo: 'recomendado', precoEntrada: 0.10, precoSaida: 0.50,
    resumo: 'Melhor custo-benefício: entende bem linguagem informal e segue as regras da loja.' },
  { id: 'gemini-3.1-flash-lite', provedor: 'google', modeloApi: 'gemini-3.1-flash-lite', nome: 'Gemini 3.1 Flash-Lite',
    selo: 'economico', precoEntrada: 0.25, precoSaida: 1.50,
    resumo: 'Rápido e barato. Tem cota gratuita, mas nela o Google pode usar os dados para treino.' },
  { id: 'gemini-3.8-flash', provedor: 'google', modeloApi: 'gemini-3.8-flash', nome: 'Gemini 3.8 Flash',
    selo: 'avancado', precoEntrada: 0.75, precoSaida: 3.75,
    resumo: 'Mais capaz em conversas longas; custa mais por mensagem.' },
  { id: 'groq-gpt-oss-20b', provedor: 'groq', modeloApi: 'openai/gpt-oss-20b', nome: 'GPT-OSS 20B (Groq)',
    selo: 'gratis_limitado', precoEntrada: 0, precoSaida: 0,
    resumo: 'Gratuito com limite diário baixo; bom para testar antes de escolher um modelo pago.' },
];

export const PROVEDORES_DE_IA: Readonly<Record<ProvedorDeIa, { readonly nome: string; readonly ondeCriarChave: string; readonly prefixo: RegExp }>> = {
  anthropic: { nome: 'Anthropic (Claude)', ondeCriarChave: 'https://console.anthropic.com/settings/keys', prefixo: /^sk-ant-[A-Za-z0-9_-]{20,}$/u },
  google: { nome: 'Google (Gemini)', ondeCriarChave: 'https://aistudio.google.com/apikey', prefixo: /^AIza[A-Za-z0-9_-]{30,}$/u },
  groq: { nome: 'Groq', ondeCriarChave: 'https://console.groq.com/keys', prefixo: /^gsk_[A-Za-z0-9]{20,}$/u },
};

export function modeloDoCatalogo(id: string): ModeloDoCatalogo | null {
  return CATALOGO_DE_MODELOS.find((m) => m.id === id) ?? null;
}

/** Formato da chave, antes de gastar uma chamada para testar. Não prova que ela vale. */
export function chaveTemFormatoValido(provedor: ProvedorDeIa, chave: string): boolean {
  return PROVEDORES_DE_IA[provedor].prefixo.test(chave.trim());
}

/** Custo estimado em US$ por 1.000 mensagens (média medida na bateria: ~3.500 tokens de entrada e ~250 de saída). */
export function custoPorMilMensagens(modelo: ModeloDoCatalogo, entrada = 3500, saida = 250): number {
  return Math.round((entrada * modelo.precoEntrada + saida * modelo.precoSaida) / 1000 * 100) / 100;
}

export function criarModeloDoCatalogo(modelo: ModeloDoCatalogo, chave: string): LanguageModel {
  switch (modelo.provedor) {
    case 'anthropic': return createAnthropic({ apiKey: chave })(modelo.modeloApi);
    case 'google': return createGoogleGenerativeAI({ apiKey: chave })(modelo.modeloApi);
    case 'groq': return createGroq({ apiKey: chave })(modelo.modeloApi);
  }
}
