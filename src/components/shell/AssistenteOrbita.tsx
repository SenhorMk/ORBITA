'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Bot, ChevronRight, X } from 'lucide-react';

import type { RespostaAssistente } from '@/services/assistenteAdministrativo/contratoAssistenteOrbita';
import {
  CANCELAR_DIGITADO, CONFIRMAR_DIGITADO, useConversaDoAssistente,
  type Acao, type Etapa, type FetchComAuth, type Turno,
} from './useConversaDoAssistente';

export { areasAlteradas } from './useConversaDoAssistente';

type Proposta = NonNullable<RespostaAssistente['proposta']>;
type Escolha = NonNullable<RespostaAssistente['escolha']>;

interface Props {
  readonly organizacaoId: string;
  readonly fetchWithAuth: FetchComAuth;
}

const sugestoes = ['Quanto vendemos nos últimos 30 dias?', 'Quais produtos estão com estoque baixo?', 'Deixa o pedido 34 como atendido'];

/** Texto do indicador enquanto o assistente trabalha. */
const textoDaEtapa: Record<Exclude<Etapa, null>, string> = {
  pensando: 'Pensando',
  preparando: 'Preparando a prévia',
  executando: 'Executando no Bling',
};

const estadosDoResultado = {
  aplicado: 'Alteração aceita no Bling e registrada no ORBITA',
  recusado: 'O Bling recusou a alteração',
  alterado_apos_previa: 'O produto mudou após a prévia; prepare outra seleção',
  indeterminado: 'Resultado desconhecido; confira no Bling antes de repetir',
  nao_enviado: 'Nenhuma alteração enviada para este produto',
} as const;

const estadosDaAcao = {
  aplicado: 'Feito',
  ja_estava: 'Já estava assim; nada enviado',
  recusado: 'Recusado',
  indeterminado: 'Resultado desconhecido; confira no Bling antes de repetir',
  nao_enviado: 'Não enviado',
} as const;

const corDoEstado = { aplicado: 'var(--accent)', ja_estava: 'var(--txt2)', recusado: 'var(--danger)', indeterminado: 'var(--warning)', nao_enviado: 'var(--txt2)', alterado_apos_previa: 'var(--warning)' } as const;

const cartao = { background: 'var(--chip)', border: '1px solid var(--line)' } as const;
const primario = { background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-fg)' } as const;

function Avatar() {
  return (
    <span aria-hidden className="mt-0.5 flex h-7 w-7 flex-none items-center justify-center rounded-full"
      style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}>
      <Bot className="h-4 w-4" />
    </span>
  );
}

/** Mensagem da pessoa: à direita, no verde do ORBITA. */
function BalaoDoUsuario({ texto }: { readonly texto: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md px-3 py-2" style={primario}>
        <span className="sr-only">Você: </span>{texto}
      </p>
    </div>
  );
}

/** Mensagem do assistente: à esquerda, com o avatar. */
function BalaoDoAssistente({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <Avatar />
      <div className="min-w-0 max-w-[88%] space-y-2 break-words rounded-2xl rounded-tl-md px-3 py-2" style={cartao}>
        <span className="sr-only">Assistente: </span>
        {children}
      </div>
    </div>
  );
}

/** "Digitando": três pontos e o que está acontecendo. */
function IndicadorDigitando({ etapa }: { readonly etapa: Exclude<Etapa, null> }) {
  return (
    <div className="flex items-start gap-2">
      <Avatar />
      <output className="flex items-center gap-2 rounded-2xl rounded-tl-md px-3 py-2" style={cartao}>
        <span className="flex gap-1" aria-hidden>
          {[0, 150, 300].map(atraso => (
            <span key={atraso} className="h-1.5 w-1.5 rounded-full motion-safe:animate-bounce"
              style={{ background: 'var(--accent)', animationDelay: atraso + 'ms' }} />
          ))}
        </span>
        <span style={{ color: 'var(--txt2)' }}>{textoDaEtapa[etapa]}…</span>
      </output>
    </div>
  );
}

function Botoes({ children }: { readonly children: ReactNode }) {
  return <div className="flex flex-wrap gap-2 pt-1">{children}</div>;
}

function EscolhaDeProdutos({ escolha, selecionados, carregando, onAlternar, onPreparar, onCancelar }: {
  readonly escolha: Escolha; readonly selecionados: readonly string[]; readonly carregando: boolean;
  readonly onAlternar: (produtoId: string) => void; readonly onPreparar: () => void; readonly onCancelar: () => void;
}) {
  return (
    <fieldset aria-label="Produtos parecidos" className="space-y-2">
      <legend className="sr-only">Escolha os produtos para alterar</legend>
      <ul className="space-y-1">
        {escolha.candidatos.map(c => <li key={c.produtoId}>
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border p-2" style={{ borderColor: 'var(--line)' }}>
            <input type="checkbox" className="mt-1" disabled={carregando}
              checked={selecionados.includes(c.produtoId)}
              onChange={() => onAlternar(c.produtoId)} />
            <span>{c.nome}{c.codigo ? ' · SKU ' + c.codigo : ''}</span>
          </label>
        </li>)}
      </ul>
      <Botoes>
        <button type="button" className="orbita-chip" style={primario} disabled={carregando || !selecionados.length} onClick={onPreparar}>
          Preparar prévia{selecionados.length ? ' (' + selecionados.length + ')' : ''}
        </button>
        <button type="button" className="orbita-chip" disabled={carregando} onClick={onCancelar}>Cancelar</button>
      </Botoes>
    </fieldset>
  );
}

/** Cartão da prévia: destacado, com o que muda e os botões. Nada muda antes do clique. */
function CartaoDePrevia({ titulo, validaAte, children }: { readonly titulo: string; readonly validaAte: string; readonly children: ReactNode }) {
  return (
    <section aria-label="Prévia" className="space-y-2 rounded-xl p-2.5" style={{ border: '1.5px solid var(--accent)', background: 'var(--modal)' }}>
      <p className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--accent)' }}>Prévia · nada muda até confirmar</p>
      <p className="font-semibold">{titulo}</p>
      {children}
      <p className="text-xs" style={{ color: 'var(--txt2)' }}>Válida até {new Date(validaAte).toLocaleTimeString('pt-BR')}.</p>
    </section>
  );
}

function PreviaDeAlteracao({ proposta, confirmacaoIniciada, carregando, onConfirmar, onCancelar }: {
  readonly proposta: Proposta; readonly confirmacaoIniciada: boolean; readonly carregando: boolean;
  readonly onConfirmar: () => void; readonly onCancelar: () => void;
}) {
  return (
    <CartaoDePrevia titulo="Alterar produtos" validaAte={proposta.expiraEm}>
      {proposta.deposito && <p className="text-xs">Saldo físico no depósito {proposta.deposito.nome}. Este valor substitui o saldo atual.</p>}
      <ul className="space-y-2">
        {proposta.itens.map(item => <li key={item.produtoId} className="rounded-lg p-2" style={cartao}>
          <p className="font-semibold">{item.nome}{item.codigo ? ' · SKU ' + item.codigo : ''}</p>
          <p className="text-xs" style={{ color: 'var(--txt2)' }}>{item.campo === 'descricao' ? 'Descrição curta' : item.campo === 'estoque' ? 'Estoque físico' : 'Nome'}</p>
          <p className="whitespace-pre-wrap">Antes: {item.anterior === '' ? '(vazio)' : item.anterior}</p>
          <p className="whitespace-pre-wrap">Depois: {item.valor}</p>
        </li>)}
      </ul>
      <Botoes>
        <button type="button" className="orbita-chip" style={primario} disabled={carregando} onClick={onConfirmar}>{confirmacaoIniciada ? 'Conferir confirmação' : 'Confirmar alterações'}</button>
        <button type="button" className="orbita-chip" disabled={carregando || confirmacaoIniciada} onClick={onCancelar}>Cancelar</button>
      </Botoes>
    </CartaoDePrevia>
  );
}

/** Prévia assinada pelo servidor de uma ação do painel (pedidos, contatos...). */
function PreviaDeAcao({ acao, carregando, onConfirmar, onCancelar }: {
  readonly acao: Acao; readonly carregando: boolean; readonly onConfirmar: () => void; readonly onCancelar: () => void;
}) {
  return (
    <CartaoDePrevia titulo={acao.titulo} validaAte={acao.expiraEm}>
      <ul className="space-y-1">
        {acao.itens.map(item => <li key={item.ref} className="rounded-lg p-2" style={cartao}>
          <p>{item.rotulo}</p>
          {(item.de !== undefined || item.para !== undefined) && <p className="font-semibold">{item.de !== undefined ? item.de + ' → ' : ''}{item.para}</p>}
        </li>)}
      </ul>
      {acao.avisos.map((aviso, i) => <p key={i} role="note" className="text-xs" style={{ color: 'var(--txt2)' }}>⚠ {aviso}</p>)}
      <Botoes>
        <button type="button" className="orbita-chip" style={primario} disabled={carregando} onClick={onConfirmar}>Confirmar</button>
        <button type="button" className="orbita-chip" disabled={carregando} onClick={onCancelar}>Cancelar</button>
      </Botoes>
    </CartaoDePrevia>
  );
}

function Recibos({ resposta }: { readonly resposta: RespostaAssistente }) {
  const linhas = [
    ...(resposta.resultados ?? []).map(r => ({ id: r.produtoId, rotulo: r.nome, estado: r.estado, texto: estadosDoResultado[r.estado], detalhe: undefined as string | undefined })),
    ...(resposta.resultadosAcao ?? []).map(r => ({ id: r.ref, rotulo: r.rotulo, estado: r.estado, texto: estadosDaAcao[r.estado], detalhe: r.detalhe })),
  ];
  if (!linhas.length) return null;
  return (
    <ul className="space-y-1">
      {linhas.map(l => <li key={l.id} className="flex items-start gap-2">
        <span aria-hidden className="mt-1.5 h-2 w-2 flex-none rounded-full" style={{ background: corDoEstado[l.estado] }} />
        <span>{l.rotulo}: {l.texto}{l.detalhe ? ' — ' + l.detalhe : ''}.</span>
      </li>)}
    </ul>
  );
}

type AcoesDoTurno = ReturnType<typeof useConversaDoAssistente>['acoes'];

function RespostaDoTurno({ turno, indice, carregando, ultimo, acoes }: {
  readonly turno: Turno; readonly indice: number; readonly carregando: boolean; readonly ultimo: boolean; readonly acoes: AcoesDoTurno;
}) {
  const { resposta } = turno;
  if (!resposta && !turno.falha) return null;
  return (
    <BalaoDoAssistente>
      {resposta && <>
        <p className="whitespace-pre-wrap">{resposta.mensagem}</p>
        {!!resposta.detalhes?.length && <ul className="ml-4 list-disc">{resposta.detalhes.map((d, i) => <li key={i}>{d}</li>)}</ul>}
        {resposta.fonte && <p className="text-xs" style={{ color: 'var(--txt2)' }}>{resposta.fonte}</p>}
        {!!resposta.sugestoes?.length && ultimo && (
          <fieldset className="flex flex-col gap-1 pt-1">
            <legend className="sr-only">Respostas sugeridas</legend>
            {resposta.sugestoes.map(s => <button key={s} type="button" className="orbita-chip justify-start text-left" disabled={carregando}
              onClick={() => acoes.responder(s)}>{s}</button>)}
          </fieldset>
        )}
        {resposta.escolha && <EscolhaDeProdutos escolha={resposta.escolha} selecionados={turno.selecionados ?? []}
          carregando={carregando} onAlternar={id => acoes.alternarCandidato(indice, id)}
          onPreparar={() => acoes.escolher(indice)} onCancelar={() => acoes.descartarEscolha(indice)} />}
        {resposta.proposta && <PreviaDeAlteracao proposta={resposta.proposta} confirmacaoIniciada={!!turno.confirmacaoIniciada}
          carregando={carregando} onConfirmar={() => acoes.confirmar(indice)} onCancelar={() => acoes.cancelar(indice)} />}
        {resposta.acao && <PreviaDeAcao acao={resposta.acao} carregando={carregando}
          onConfirmar={() => acoes.confirmar(indice)} onCancelar={() => acoes.cancelar(indice)} />}
        <Recibos resposta={resposta} />
        {turno.chave && <p className="text-xs" style={{ color: 'var(--txt2)' }}>Confirmação: {turno.chave}</p>}
      </>}
      {turno.falha && <p role="alert" style={{ color: 'var(--warning)' }}>{turno.falha}</p>}
    </BalaoDoAssistente>
  );
}

function CampoDePergunta({ campoId, texto, setTexto, temProposta, carregando, onEnviar, onFechar }: {
  readonly campoId: string; readonly texto: string; readonly setTexto: (texto: string) => void;
  readonly temProposta: boolean; readonly carregando: boolean;
  readonly onEnviar: (evento: FormEvent<HTMLFormElement>) => void; readonly onFechar: () => void;
}) {
  const valor = texto.trim();
  const podeEnviar = temProposta ? CONFIRMAR_DIGITADO.test(valor) || CANCELAR_DIGITADO.test(valor) : valor.length >= 4;
  return (
    <form onSubmit={onEnviar} className="flex items-end gap-2 border-t pt-3" style={{ borderColor: 'var(--line)' }}>
      <div className="min-w-0 flex-1">
        <label htmlFor={campoId} className="sr-only">Pergunta para o Assistente ORBITA</label>
        <textarea id={campoId} rows={2} value={texto} onChange={e => setTexto(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') onFechar();
            // Enter envia, Shift+Enter quebra a linha (como no cockpit de atendimento).
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
          }}
          maxLength={4500}
          placeholder={temProposta ? 'Escreva "confirmo" ou "cancelar", ou use os botões' : 'Pergunte ou peça uma alteração…'}
          className="w-full resize-none rounded-xl border bg-transparent px-3 py-2" style={{ borderColor: 'var(--line)' }} />
      </div>
      <button type="submit" disabled={carregando || !podeEnviar} aria-label="Enviar pergunta" className="orbita-chip p-2.5"
        style={podeEnviar && !carregando ? primario : undefined}>
        <ChevronRight className="h-4 w-4" aria-hidden />
      </button>
    </form>
  );
}

export function AssistenteOrbita({ organizacaoId, fetchWithAuth }: Props) {
  const regiaoId = useId();
  const campoId = useId();
  const botao = useRef<HTMLButtonElement>(null);
  const conversa = useRef<HTMLDivElement>(null);
  const [aberto, setAberto] = useState(false);
  const { texto, setTexto, turnos, etapa, carregando, temProposta, enviar, acoes } = useConversaDoAssistente(organizacaoId, fetchWithAuth);

  // A última mensagem (ou o "digitando") sempre à vista.
  useEffect(() => {
    const el = conversa.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turnos, etapa, aberto]);

  function fechar() {
    setAberto(false);
    botao.current?.focus();
  }

  return (
    <>
      <button ref={botao} type="button" className="orbita-acao" aria-expanded={aberto}
        aria-controls={regiaoId} onClick={() => setAberto(anterior => !anterior)}
        style={{ border: '1.5px solid var(--accent)' }}>
        <Bot className="h-4 w-4" aria-hidden /> Assistente ORBITA
      </button>
      {aberto && (
        <aside id={regiaoId} aria-label="Assistente ORBITA"
          className="fixed inset-x-3 bottom-3 z-[70] flex max-h-[min(78dvh,46rem)] flex-col gap-3 rounded-2xl border p-3 text-sm shadow-xl sm:left-auto sm:right-5 sm:w-[min(28rem,calc(100vw-2rem))]"
          // Mesmo vidro dos modais: sem o desfoque, o gráfico de trás aparecia através do painel.
          style={{ background: 'var(--modal)', borderColor: 'var(--line)', color: 'var(--txt)', backdropFilter: 'blur(var(--blur-modal)) saturate(1.4)', WebkitBackdropFilter: 'blur(var(--blur-modal)) saturate(1.4)' }}>
          <header className="flex items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--line)' }}>
            <div className="flex items-center gap-2">
              <Avatar />
              <div>
                <h2 className="font-semibold leading-tight">Assistente ORBITA</h2>
                <p className="text-xs leading-tight" style={{ color: etapa ? 'var(--accent)' : 'var(--txt2)' }}>
                  {etapa ? textoDaEtapa[etapa] + '…' : 'Consulta e altera com prévia'}
                </p>
              </div>
            </div>
            <button type="button" onClick={fechar} aria-label="Fechar assistente" className="orbita-chip">
              <X className="h-4 w-4" aria-hidden />
            </button>
          </header>
          <div ref={conversa} role="log" aria-label="Conversa" className="min-h-24 space-y-3 overflow-y-auto overscroll-contain pr-1">
            {turnos.length === 0 && (
              <BalaoDoAssistente>
                <p>Olá! Posso consultar vendas, estoque e pedidos, ou fazer alterações: você sempre confere a prévia antes.</p>
                <div className="flex flex-col gap-1">
                  {sugestoes.map(sugestao => (
                    <button type="button" key={sugestao} className="orbita-chip justify-start text-left" onClick={() => setTexto(sugestao)}>{sugestao}</button>
                  ))}
                </div>
              </BalaoDoAssistente>
            )}
            {turnos.map((turno, indice) => (
              <div key={indice} className="space-y-3">
                <BalaoDoUsuario texto={turno.pergunta} />
                <RespostaDoTurno turno={turno} indice={indice} carregando={carregando} ultimo={indice === turnos.length - 1} acoes={acoes} />
              </div>
            ))}
            {etapa && <IndicadorDigitando etapa={etapa} />}
          </div>
          <CampoDePergunta campoId={campoId} texto={texto} setTexto={setTexto} temProposta={temProposta}
            carregando={carregando} onEnviar={enviar} onFechar={fechar} />
        </aside>
      )}
    </>
  );
}
