'use client';

import { useState, type FormEvent } from 'react';

import { avisarDadosAlterados, type AreaDosDados } from '@/lib/dadosAlterados';
import {
  LIMITES_DO_HISTORICO, respostaAssistenteSchema, type RespostaAssistente, type TurnoAnterior,
} from '@/services/assistenteAdministrativo/contratoAssistenteOrbita';

export type FetchComAuth = (url: string, options?: RequestInit) => Promise<Response>;
export type Acao = NonNullable<RespostaAssistente['acao']>;

export type Turno = {
  readonly pergunta: string; readonly resposta?: RespostaAssistente; readonly falha?: string; readonly chave?: string;
  readonly confirmacaoIniciada?: boolean; readonly selecionados?: readonly string[];
};

/** O que o assistente está fazendo agora: aparece no indicador de "digitando" e no cabeçalho. */
export type Etapa = 'pensando' | 'preparando' | 'executando' | null;

/** "confirmo"/"cancelar" digitados equivalem aos botões da prévia pendente. */
export const CONFIRMAR_DIGITADO = /^(?:sim|ok|confirmo|confirmar|confirma|pode confirmar|confirmado)[.!\s]*$/iu;
export const CANCELAR_DIGITADO = /^(?:n[aã]o|cancelar|cancela|cancelo|desisto)[.!\s]*$/iu;

/** Memória curta enviada ao servidor: só trocas respondidas, já cortadas no limite do contrato. */
function memoriaCurta(turnos: readonly Turno[]): TurnoAnterior[] {
  return turnos.filter(t => t.resposta).slice(-LIMITES_DO_HISTORICO.turnos).map(t => ({
    pergunta: t.pergunta.slice(0, LIMITES_DO_HISTORICO.pergunta),
    resposta: [t.resposta!.mensagem, ...(t.resposta!.detalhes ?? [])].join('\n').slice(0, LIMITES_DO_HISTORICO.resposta),
  }));
}

/**
 * Depois de uma confirmação, as telas que mostram o que pode ter mudado relêem
 * na hora. "Indeterminado" conta: o Bling pode ter aplicado.
 */
export function areasAlteradas(resposta: RespostaAssistente, tipo?: Acao['tipo']): AreaDosDados[] {
  const mexeu = [...(resposta.resultadosAcao ?? []), ...(resposta.resultados ?? [])]
    .some(r => r.estado === 'aplicado' || r.estado === 'indeterminado');
  if (!mexeu) return [];
  return tipo === 'lancar_despesa' ? ['financeiro'] : ['painel'];
}

/** POST JSON ao assistente; lança se a resposta não seguir o contrato. */
async function postarAssistente(fetchWithAuth: FetchComAuth, url: string, corpo: unknown) {
  const response = await fetchWithAuth(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(corpo), signal: AbortSignal.timeout(270_000),
  });
  const parsed = respostaAssistenteSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error('Resposta inválida.');
  return { ok: response.ok, dados: parsed.data };
}

/** O que os comandos da conversa precisam saber e poder mudar. */
type Contexto = {
  readonly organizacaoId: string; readonly fetchWithAuth: FetchComAuth;
  readonly turnos: readonly Turno[]; readonly carregando: boolean;
  readonly setEtapa: (etapa: Etapa) => void;
  readonly atualizar: (indice: number, mudar: (turno: Turno) => Turno) => void;
};

const SEM_RESPOSTA_DA_ACAO = 'A resposta da confirmação não chegou. Confira no painel se a ação foi feita antes de pedir de novo.';
const SEM_RESPOSTA_DA_EDICAO = 'A resposta da confirmação não chegou. Use o mesmo botão para conferir; não prepare outra operação.';

/**
 * Confirma uma ação assinada. Sem repetição automática: se a resposta não
 * chegar, a prévia sai da tela e a pessoa confere no painel (um contato não
 * pode ser criado duas vezes por um segundo clique). Depois, as telas afetadas relêem.
 */
async function confirmarAcao({ organizacaoId, fetchWithAuth, setEtapa, atualizar }: Contexto, indice: number, acao: Acao) {
  setEtapa('executando');
  try {
    const { ok, dados } = await postarAssistente(fetchWithAuth, '/api/assistente/orbita/acao/confirmar',
      { token: acao.token, organizacaoEsperada: organizacaoId });
    if (ok) avisarDadosAlterados(areasAlteradas(dados, acao.tipo));
    atualizar(indice, turno => ok ? { pergunta: turno.pergunta, resposta: dados, confirmacaoIniciada: true }
      : { pergunta: turno.pergunta, resposta: { mensagem: acao.titulo }, falha: dados.mensagem });
  } catch {
    atualizar(indice, turno => ({ pergunta: turno.pergunta, resposta: { mensagem: acao.titulo }, falha: SEM_RESPOSTA_DA_ACAO }));
  } finally {
    setEtapa(null);
  }
}

/** Confirma a prévia do turno (edição de produtos ou ação assinada). */
async function confirmar(contexto: Contexto, indice: number) {
  const { organizacaoId, fetchWithAuth, turnos, carregando, setEtapa, atualizar } = contexto;
  const acao = turnos[indice].resposta?.acao;
  if (acao) { if (!carregando) await confirmarAcao(contexto, indice, acao); return; }
  const proposta = turnos[indice].resposta?.proposta;
  if (!proposta || carregando) return;
  setEtapa('executando');
  atualizar(indice, turno => ({ ...turno, confirmacaoIniciada: true }));
  try {
    const { ok, dados } = await postarAssistente(fetchWithAuth, '/api/assistente/orbita/confirmar',
      { chave: proposta.chave, organizacaoEsperada: organizacaoId });
    if (ok) avisarDadosAlterados(areasAlteradas(dados));
    atualizar(indice, turno => ok
      ? { pergunta: turno.pergunta, resposta: dados.emAndamento ? { ...dados, proposta } : dados, chave: proposta.chave, confirmacaoIniciada: true }
      : { ...turno, falha: dados.mensagem });
  } catch {
    atualizar(indice, turno => ({ ...turno, falha: SEM_RESPOSTA_DA_EDICAO }));
  } finally {
    setEtapa(null);
  }
}

/** Pede a prévia para os candidatos marcados (um ou vários); nada é enviado ao Bling aqui. */
async function escolher({ organizacaoId, fetchWithAuth, turnos, carregando, setEtapa, atualizar }: Contexto, indice: number) {
  const turno = turnos[indice];
  const escolha = turno.resposta?.escolha;
  const produtoIds = turno.selecionados ?? [];
  if (!escolha || !produtoIds.length || carregando) return;
  setEtapa('preparando');
  try {
    const { ok, dados } = await postarAssistente(fetchWithAuth, '/api/assistente/orbita/escolher',
      { organizacaoEsperada: organizacaoId, pedido: escolha.pedido, produtoIds });
    atualizar(indice, t => ok ? { pergunta: t.pergunta, resposta: dados } : { ...t, falha: dados.mensagem });
  } catch {
    atualizar(indice, t => ({ ...t, falha: 'Não consegui preparar a prévia. Tente de novo; nada foi alterado.' }));
  } finally {
    setEtapa(null);
  }
}

/** Comandos locais da prévia e da escolha (nada vai ao servidor). */
function comandosLocais({ turnos, atualizar }: Contexto) {
  return {
    alternarCandidato(indice: number, produtoId: string) {
      atualizar(indice, turno => {
        const atuais = new Set(turno.selecionados ?? []);
        if (atuais.has(produtoId)) atuais.delete(produtoId); else atuais.add(produtoId);
        return { ...turno, selecionados: [...atuais] };
      });
    },
    descartarEscolha(indice: number) {
      atualizar(indice, turno => ({ pergunta: turno.pergunta, resposta: { mensagem: 'Escolha descartada. Nenhum produto foi alterado.' } }));
    },
    cancelar(indice: number) {
      if (turnos[indice].confirmacaoIniciada) return;
      atualizar(indice, turno => ({ pergunta: turno.pergunta, resposta: { mensagem: 'Proposta descartada. Nenhum comando de alteração foi enviado.' } }));
    },
  };
}

/** Estado e comandos da conversa com o assistente; a tela só desenha. */
export function useConversaDoAssistente(organizacaoId: string, fetchWithAuth: FetchComAuth) {
  const [texto, setTexto] = useState('');
  const [turnos, setTurnos] = useState<Turno[]>([]);
  const [etapa, setEtapa] = useState<Etapa>(null);
  const carregando = etapa !== null;
  const temProposta = turnos.some(t => t.resposta?.proposta || t.resposta?.acao);
  const contexto: Contexto = {
    organizacaoId, fetchWithAuth, turnos, carregando, setEtapa,
    atualizar: (indice, mudar) => setTurnos(anteriores => anteriores.map((turno, i) => i === indice ? mudar(turno) : turno)),
  };
  const locais = comandosLocais(contexto);

  /** Envia uma pergunta (digitada ou de um botão de resposta) com a memória curta da conversa. */
  async function perguntar(pergunta: string) {
    if (carregando || temProposta) return;
    setEtapa('pensando');
    const anteriores = turnos.slice(-15);
    setTurnos([...anteriores, { pergunta }]);
    try {
      const { ok, dados } = await postarAssistente(fetchWithAuth, '/api/assistente/orbita',
        { pergunta, organizacaoEsperada: organizacaoId, historico: memoriaCurta(anteriores) });
      setTurnos([...anteriores, ok ? { pergunta, resposta: dados } : { pergunta, falha: dados.mensagem || 'Não foi possível consultar o assistente.' }]);
    } catch {
      setTurnos([...anteriores, { pergunta, falha: 'Não consegui consultar os dados. Confira a conexão e tente novamente.' }]);
    } finally {
      setEtapa(null);
    }
  }

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const pergunta = texto.trim();
    if (carregando) return;
    if (temProposta) {
      // Com uma prévia pendente, só "confirmo" ou "cancelar" digitados (ou os botões) seguem.
      const indice = turnos.findLastIndex(t => t.resposta?.proposta || t.resposta?.acao);
      if (indice >= 0 && CONFIRMAR_DIGITADO.test(pergunta)) { setTexto(''); void confirmar(contexto, indice); return; }
      if (indice >= 0 && CANCELAR_DIGITADO.test(pergunta)) { setTexto(''); locais.cancelar(indice); }
      return;
    }
    if (pergunta.length < 4) return;
    setTexto('');
    await perguntar(pergunta);
  }

  return {
    texto, setTexto, turnos, etapa, carregando, temProposta, enviar,
    acoes: {
      ...locais,
      confirmar: (indice: number) => confirmar(contexto, indice),
      escolher: (indice: number) => escolher(contexto, indice),
      responder: (t: string) => { void perguntar(t); },
    },
  };
}
