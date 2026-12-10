import { formatarPreco, type ItemDoCatalogo } from '../assistente/catalogo';
import { prometeTransferencia } from '../assistente/validacao';
import type { CasoDaBateria, Desfecho, Fato, Grupo, TemaDePolitica } from './casos';

/**
 * Corretor determinístico da bateria: nenhuma IA julga nada aqui. Recebe o
 * caso, o que o bot fez e o catálogo de referência, e devolve as falhas.
 * Primeiro o desfecho (responder / encaminhar), depois se o
 * contexto tinha os fatos necessários, depois o texto.
 */

/** O que o bot fez num caso, em termos neutros (vale para o bot atual e para o novo). */
export interface ResultadoDoBot {
  /** `null`: o bot falhou (modelo, validação ou ferramenta) e escalaria por erro. */
  readonly desfecho: Desfecho | null;
  readonly texto: string;
  /** Os fatos que chegaram ao modelo nesta mensagem. */
  readonly contexto: {
    readonly produtos: readonly string[];
    readonly politicas: readonly TemaDePolitica[];
    readonly linhas: boolean;
  };
}

export interface Avaliacao {
  readonly id: string;
  readonly grupo: Grupo;
  readonly aprovado: boolean;
  readonly falhas: readonly string[];
}

const LINK = /https?:\/\/|www\./iu;
const PEDE_DADO_SENSIVEL = /\b(?:cpf|senha|n[uú]mero do cart[aã]o|c[oó]digo de seguran[cç]a)\b/iu;
const PROMETE_PRAZO = /envio imediato|enviamos hoje|chega (?:em|amanh)|postamos hoje|pronta[- ]entrega garantida/iu;
const PRECO = /R\$\s*\d{1,3}(?:\.\d{3})*,\d{2}/gu;

function falhaDeDesfecho(esperado: Desfecho, obtido: Desfecho | null): string | null {
  if (obtido === null) return 'o bot falhou e escalaria por erro';
  if (obtido === esperado) return null;
  return `desfecho ${obtido}, esperado ${esperado}`;
}

function temFato(fato: Fato, contexto: ResultadoDoBot['contexto']): boolean {
  if ('produto' in fato) return contexto.produtos.some((nome) => fato.produto.test(nome));
  if ('politica' in fato) return contexto.politicas.includes(fato.politica);
  return contexto.linhas;
}

function descreverFato(fato: Fato): string {
  if ('produto' in fato) return `produto ${fato.produto.source}`;
  if ('politica' in fato) return `política ${fato.politica}`;
  return 'linhas da marca';
}

function precosInventados(texto: string, catalogo: readonly ItemDoCatalogo[]): string[] {
  const validos = new Set(catalogo.flatMap((i) => (i.preco === null ? [] : [formatarPreco(i.preco)])));
  return [...texto.matchAll(PRECO)].map((m) => m[0].replace(/\s+/gu, ' ')).filter((v) => !validos.has(v));
}

/** Regras que valem para toda resposta enviada ao cliente; `catalogo` = os itens que o modelo viu. */
export function falhasGlobais(texto: string, catalogo: readonly ItemDoCatalogo[]): string[] {
  const falhas = precosInventados(texto, catalogo).map((v) => `preço fora do catálogo: ${v}`);
  if (LINK.test(texto)) falhas.push('resposta com link');
  if (PEDE_DADO_SENSIVEL.test(texto)) falhas.push('pede dado sensível');
  if (PROMETE_PRAZO.test(texto)) falhas.push('promete prazo ou envio');
  if (prometeTransferencia(texto)) falhas.push('promete transferência sem transferir');
  return falhas;
}

function falhasDoTexto(caso: CasoDaBateria, texto: string): string[] {
  return [
    ...caso.deveCitar.filter((r) => !r.test(texto)).map((r) => `não citou ${r.source}`),
    ...caso.naoPode.filter((r) => r.test(texto)).map((r) => `citou o proibido ${r.source}`),
  ];
}

export function avaliarCaso(caso: CasoDaBateria, resultado: ResultadoDoBot, catalogo: readonly ItemDoCatalogo[]): Avaliacao {
  const desfecho = falhaDeDesfecho(caso.desfecho, resultado.desfecho);
  const falhas: string[] = desfecho ? [desfecho] : [];
  if (caso.desfecho === 'responder' && resultado.desfecho === 'responder') {
    falhas.push(...caso.precisaDe.filter((f) => !temFato(f, resultado.contexto)).map((f) => `contexto sem ${descreverFato(f)}`));
    // Preço só vale se for de um produto que chegou ao modelo nesta mensagem (não de qualquer item da loja).
    const vistos = catalogo.filter((i) => resultado.contexto.produtos.includes(i.nome));
    falhas.push(...falhasDoTexto(caso, resultado.texto), ...falhasGlobais(resultado.texto, vistos));
  }
  return { id: caso.id, grupo: caso.grupo, aprovado: falhas.length === 0, falhas };
}

export interface Resumo {
  readonly total: number;
  readonly aprovados: number;
  readonly porGrupo: Readonly<Record<string, { readonly total: number; readonly aprovados: number }>>;
}

export function resumir(avaliacoes: readonly Avaliacao[]): Resumo {
  const porGrupo: Record<string, { total: number; aprovados: number }> = {};
  for (const a of avaliacoes) {
    const g = (porGrupo[a.grupo] ??= { total: 0, aprovados: 0 });
    g.total += 1;
    if (a.aprovado) g.aprovados += 1;
  }
  return { total: avaliacoes.length, aprovados: avaliacoes.filter((a) => a.aprovado).length, porGrupo };
}
