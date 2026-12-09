import { generateText, APICallError } from 'ai';
import { z } from 'zod';
import {
  carimbarAprovacoes, configuracaoPadrao, ConfiguracaoDoAssistenteSchema, pendenciasParaAtivar,
  type ConfiguracaoDoAssistente,
} from './configuracao';
import { CATALOGO_DE_MODELOS, chaveTemFormatoValido, criarModeloDoCatalogo, modeloDoCatalogo, type ModeloDoCatalogo, type ProvedorDeIa } from './modelos';

/**
 * Regras do servidor para a aba Assistente. Rotas HTTP só autenticam e
 * repassam; tudo que decide fica aqui, com dependências injetadas para teste.
 */

export interface Ator { readonly organizacaoId: string; readonly atorId: string }
export type RespostaRpc = { readonly data: unknown; readonly error: { readonly code?: string } | null };
export type ResultadoDoTeste = 'valida' | 'recusada' | 'indisponivel';

export interface DependenciasDoAssistente {
  rpc(nome: string, argumentos: Record<string, unknown>): Promise<RespostaRpc>;
  cifrar(texto: string): string | null;
  testarChave(modelo: ModeloDoCatalogo, chave: string): Promise<ResultadoDoTeste>;
  auditar(ator: Ator, acao: 'assistant.config_changed' | 'assistant.api_key_changed', metadata: Record<string, unknown>): Promise<void>;
  agora(): Date;
}

export type Falha = { readonly ok: false; readonly status: 400 | 403 | 409 | 422 | 503; readonly motivo: string; readonly detalhes?: readonly string[] };

const Chave = z.object({ provedor: z.enum(['anthropic', 'google', 'groq']), final: z.string(), situacao: z.enum(['nao_testada', 'valida', 'recusada']),
  testadaEm: z.string().nullable() }).nullable();
const Leitura = z.object({ config: z.unknown().nullable(), versao: z.number().int().nonnegative(), chave: Chave });
export type ChaveSalva = z.infer<typeof Chave>;

function falhaDoRpc(erro: { readonly code?: string }): Falha {
  return erro.code === '42501' ? { ok: false, status: 403, motivo: 'sem_permissao' } : { ok: false, status: 503, motivo: 'indisponivel' };
}

async function lerBruto(deps: DependenciasDoAssistente, ator: Ator) {
  const { data, error } = await deps.rpc('ler_configuracao_assistente', { p_org: ator.organizacaoId, p_ator: ator.atorId });
  if (error) return falhaDoRpc(error);
  const lido = Leitura.safeParse(data);
  if (!lido.success) return { ok: false, status: 503, motivo: 'indisponivel' } as const;
  const config = lido.data.config === null ? null : ConfiguracaoDoAssistenteSchema.safeParse(lido.data.config);
  if (config && !config.success) return { ok: false, status: 503, motivo: 'configuracao_corrompida' } as const;
  return { ok: true, config: config?.data ?? null, versao: lido.data.versao, chave: lido.data.chave } as const;
}

/** Chave só "conta" se foi testada, é do provedor do modelo escolhido e funcionou. */
function chaveServe(config: ConfiguracaoDoAssistente, chave: ChaveSalva): boolean {
  return chave !== null && chave.situacao === 'valida' && modeloDoCatalogo(config.modelo)?.provedor === chave.provedor;
}

export async function lerAssistente(deps: DependenciasDoAssistente, ator: Ator, nomeDaOrganizacao: string) {
  const lido = await lerBruto(deps, ator);
  if (!lido.ok) return lido;
  const config = lido.config ?? configuracaoPadrao(nomeDaOrganizacao);
  return { ok: true as const, config, versao: lido.versao, chave: lido.chave, pendencias: pendenciasParaAtivar(config, chaveServe(config, lido.chave)) };
}

const Salvar = z.object({ config: z.unknown(), versaoEsperada: z.number().int().nonnegative() }).strict();

export async function salvarAssistente(deps: DependenciasDoAssistente, ator: Ator, corpo: unknown) {
  const pedido = Salvar.safeParse(corpo);
  if (!pedido.success) return { ok: false, status: 400, motivo: 'pedido_invalido' } as Falha;
  const nova = ConfiguracaoDoAssistenteSchema.safeParse(pedido.data.config);
  if (!nova.success) {
    return { ok: false, status: 422, motivo: 'configuracao_invalida', detalhes: nova.error.issues.slice(0, 10).map((i) => `${i.path.join('.')}: ${i.message}`) } as Falha;
  }
  const atual = await lerBruto(deps, ator);
  if (!atual.ok) return atual;
  if (atual.versao !== pedido.data.versaoEsperada) return { ok: false, status: 409, motivo: 'conflito_de_versao' } as Falha;
  const config = carimbarAprovacoes(atual.config, nova.data, ator.atorId, deps.agora());
  const pendencias = pendenciasParaAtivar(config, chaveServe(config, atual.chave));
  if (config.ativo && pendencias.length) return { ok: false, status: 422, motivo: 'nao_pode_ativar', detalhes: pendencias } as Falha;

  const { data, error } = await deps.rpc('salvar_configuracao_assistente',
    { p_org: ator.organizacaoId, p_ator: ator.atorId, p_config: config, p_versao: pedido.data.versaoEsperada });
  if (error) return falhaDoRpc(error);
  if (data === 'conflito') return { ok: false, status: 409, motivo: 'conflito_de_versao' } as Falha;
  if (data !== 'aplicado') return { ok: false, status: 503, motivo: 'indisponivel' } as Falha;
  await deps.auditar(ator, 'assistant.config_changed', {
    versao: pedido.data.versaoEsperada + 1, ativo: config.ativo, modelo: config.modelo, preset: config.tom.preset,
    secoes: secoesAlteradas(atual.config, config),
  }).catch(() => undefined);
  return { ok: true as const, config, versao: pedido.data.versaoEsperada + 1, pendencias };
}

function secoesAlteradas(antes: ConfiguracaoDoAssistente | null, depois: ConfiguracaoDoAssistente): string[] {
  const chaves = ['ativo', 'modelo', 'identidade', 'tom', 'permissoes', 'conhecimento', 'canais'] as const;
  return chaves.filter((k) => JSON.stringify(antes?.[k]) !== JSON.stringify(depois[k]));
}

const NovaChave = z.object({ provedor: z.enum(['anthropic', 'google', 'groq']), chave: z.string().trim().min(10).max(300) }).strict();

/** O modelo mais barato do provedor: testar a chave custa uma fração de centavo. */
function modeloDeTeste(provedor: ProvedorDeIa): ModeloDoCatalogo {
  const doProvedor = CATALOGO_DE_MODELOS.filter((m) => m.provedor === provedor);
  return [...doProvedor].sort((a, b) => a.precoEntrada - b.precoEntrada)[0];
}

export async function salvarChave(deps: DependenciasDoAssistente, ator: Ator, corpo: unknown) {
  const pedido = NovaChave.safeParse(corpo);
  if (!pedido.success) return { ok: false, status: 400, motivo: 'pedido_invalido' } as Falha;
  const { provedor, chave } = pedido.data;
  if (!chaveTemFormatoValido(provedor, chave)) return { ok: false, status: 422, motivo: 'formato_de_chave_invalido' } as Falha;
  // Gestão primeiro: quem não pode gerir não gasta chamada no provedor.
  const atual = await lerBruto(deps, ator);
  if (!atual.ok) return atual;
  const teste = await deps.testarChave(modeloDeTeste(provedor), chave);
  if (teste === 'indisponivel') return { ok: false, status: 503, motivo: 'provedor_indisponivel' } as Falha;
  // Chave recusada não é guardada: não serve para nada e seria um segredo a mais no banco.
  if (teste === 'recusada') return { ok: false, status: 422, motivo: 'chave_recusada' } as Falha;
  const cifrada = deps.cifrar(chave);
  if (!cifrada) return { ok: false, status: 503, motivo: 'cofre_indisponivel' } as Falha;
  const { error } = await deps.rpc('salvar_chave_api_assistente', { p_org: ator.organizacaoId, p_ator: ator.atorId,
    p_provedor: provedor, p_chave_cifrada: cifrada, p_final: chave.slice(-4), p_situacao: teste });
  if (error) return falhaDoRpc(error);
  await deps.auditar(ator, 'assistant.api_key_changed', { operacao: 'salvar', provedor, situacao: teste }).catch(() => undefined);
  return { ok: true as const, chave: { provedor, final: chave.slice(-4), situacao: teste, testadaEm: deps.agora().toISOString() } };
}

export async function removerChave(deps: DependenciasDoAssistente, ator: Ator) {
  const { error } = await deps.rpc('remover_chave_api_assistente', { p_org: ator.organizacaoId, p_ator: ator.atorId });
  if (error) return falhaDoRpc(error);
  await deps.auditar(ator, 'assistant.api_key_changed', { operacao: 'remover' }).catch(() => undefined);
  return { ok: true as const };
}

/** Teste real: uma chamada mínima. 401/403 é chave recusada; o resto é indisponibilidade. */
export async function testarChaveNoProvedor(modelo: ModeloDoCatalogo, chave: string): Promise<ResultadoDoTeste> {
  try {
    await generateText({ model: criarModeloDoCatalogo(modelo, chave), prompt: 'Responda apenas: ok', maxOutputTokens: 5,
      maxRetries: 0, abortSignal: AbortSignal.timeout(10_000) });
    return 'valida';
  } catch (erro) {
    if (APICallError.isInstance(erro) && (erro.statusCode === 401 || erro.statusCode === 403)) return 'recusada';
    return 'indisponivel';
  }
}
