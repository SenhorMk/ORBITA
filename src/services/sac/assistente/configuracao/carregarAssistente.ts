import type { LanguageModel } from 'ai';
import type { ConhecimentoDaOrganizacao } from '../conhecimento';
import type { NomeDaFerramenta } from '../ferramentas';
import { ConfiguracaoDoAssistenteSchema, ferramentasPermitidas, type ConfiguracaoDoAssistente } from './configuracao';
import { conhecimentoDaConfiguracao, instrucoesDeEstilo } from './instrucoes';
import { criarModeloDoCatalogo, modeloDoCatalogo, type ModeloDoCatalogo } from './modelos';

/**
 * O worker lê a configuração que o cliente salvou na aba Assistente.
 * Qualquer dúvida fecha: sem configuração válida, sem chave do provedor certo
 * ou com chave que não decifra, o assistente não atende.
 */

export interface AssistenteCarregado {
  readonly _tag: 'Pronto';
  readonly versao: number;
  readonly config: ConfiguracaoDoAssistente;
  readonly conhecimento: ConhecimentoDaOrganizacao;
  readonly estilo: string;
  readonly permitidas: ReadonlySet<NomeDaFerramenta>;
  readonly modeloDoCatalogo: ModeloDoCatalogo;
  readonly modelo: LanguageModel;
}
export type ResultadoDaCarga =
  | AssistenteCarregado
  /** A organização nunca salvou a aba: o worker pode seguir a configuração antiga. */
  | { readonly _tag: 'SemConfiguracao' }
  | { readonly _tag: 'Desligado'; readonly versao: number; readonly config: ConfiguracaoDoAssistente }
  | { readonly _tag: 'Indisponivel'; readonly motivo: 'banco' | 'configuracao_invalida' | 'sem_chave' | 'chave_ilegivel' };

export interface DependenciasDaCarga {
  rpc(nome: 'configuracao_assistente_para_worker', argumentos: { p_org: string }): Promise<{ data: unknown; error: unknown }>;
  /** `null` quando a chave não decifra (adulterada ou de outra ENCRYPTION_KEY). */
  decifrar(cifrada: string): string | null;
  criarModelo?: (modelo: ModeloDoCatalogo, chave: string) => LanguageModel;
}

export async function carregarAssistente(deps: DependenciasDaCarga, organizacaoId: string): Promise<ResultadoDaCarga> {
  const { data, error } = await deps.rpc('configuracao_assistente_para_worker', { p_org: organizacaoId });
  if (error) return { _tag: 'Indisponivel', motivo: 'banco' };
  if (data === null) return { _tag: 'SemConfiguracao' };
  const bruto = data as { config?: unknown; versao?: unknown; provedor?: unknown; chaveCifrada?: unknown };
  const config = ConfiguracaoDoAssistenteSchema.safeParse(bruto.config);
  if (!config.success || typeof bruto.versao !== 'number') return { _tag: 'Indisponivel', motivo: 'configuracao_invalida' };
  if (!config.data.ativo) return { _tag: 'Desligado', versao: bruto.versao, config: config.data };
  const escolhido = modeloDoCatalogo(config.data.modelo);
  if (!escolhido || bruto.provedor !== escolhido.provedor || typeof bruto.chaveCifrada !== 'string') return { _tag: 'Indisponivel', motivo: 'sem_chave' };
  const chave = deps.decifrar(bruto.chaveCifrada);
  if (!chave) return { _tag: 'Indisponivel', motivo: 'chave_ilegivel' };
  return {
    _tag: 'Pronto', versao: bruto.versao, config: config.data,
    conhecimento: conhecimentoDaConfiguracao(organizacaoId, config.data),
    estilo: instrucoesDeEstilo(config.data),
    permitidas: ferramentasPermitidas(config.data),
    modeloDoCatalogo: escolhido,
    modelo: (deps.criarModelo ?? criarModeloDoCatalogo)(escolhido, chave),
  };
}

/**
 * Releitura com cache curto: o cliente salva na tela e o worker pega em até
 * `ttlMs`. Falha de banco não fica em cache, e enquanto o banco está fora o
 * resultado é `Indisponivel` (não atende), nunca a última versão boa.
 */
export function criarFonteDoAssistente(deps: DependenciasDaCarga, organizacaoId: string,
  opcoes: { readonly ttlMs?: number; readonly agora?: () => number } = {}) {
  const ttl = opcoes.ttlMs ?? 60_000;
  const agora = opcoes.agora ?? Date.now;
  let cache: { valor: ResultadoDaCarga; ate: number } | null = null;
  return async function lerAssistente(): Promise<ResultadoDaCarga> {
    if (cache && agora() < cache.ate) return cache.valor;
    const valor = await carregarAssistente(deps, organizacaoId).catch((): ResultadoDaCarga => ({ _tag: 'Indisponivel', motivo: 'banco' }));
    cache = valor._tag === 'Indisponivel' && valor.motivo === 'banco' ? null : { valor, ate: agora() + ttl };
    return valor;
  };
}
