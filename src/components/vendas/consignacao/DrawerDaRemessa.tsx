'use client';

import { useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';

import { Modal } from '@/components/ui/modal';
import { naLoja, podeEditarRemessa } from '@/lib/consignacao/resumoDaRemessa';
import { NovaRemessaModal } from './NovaRemessaModal';

import { avisoDoBling, brl, diaCurto, enviarConsignacao, type RemessaComResumo } from './apiDaConsignacao';

type Acao = 'pagamento' | 'conferencia' | 'devolucao';

const ROTULO_DA_ACAO: Record<Acao, string> = {
  pagamento: 'Registrar pagamento',
  conferencia: 'Conferir o que está na loja',
  devolucao: 'Registrar devolução',
};

const ROTULO_DO_EVENTO: Record<string, string> = {
  pagamento: 'Pagamento',
  conferencia: 'Conferência',
  devolucao: 'Devolução',
  encerramento: 'Encerrada',
  edicao: 'Edição da consignação',
};

const ROTULO_DO_BLING: Record<string, string> = {
  pendente: 'Bling pendente',
  falhou: 'Bling recusou',
  indeterminado: 'Sem confirmação no Bling',
};

function hoje(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

function Indicador({ rotulo, valor, destaque }: { rotulo: string; valor: string; destaque?: boolean }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3">
      <p className="text-[11px] uppercase tracking-wider text-slate-400">{rotulo}</p>
      <p className={`text-lg font-bold ${destaque ? 'text-amber-300' : 'text-white'}`}>{valor}</p>
    </div>
  );
}

/** Tabela de itens (enviado, devolvido, vendido, na loja) e histórico de acertos. */
/** "Conferi no Bling": para um lançamento sem confirmação, a pessoa diz o que viu lá. */
function ConferirNoBling({ rotulo, onConferir }: { readonly rotulo: string; readonly onConferir: (entrou: boolean) => void }) {
  return (
    <span className="flex flex-wrap items-center gap-1 text-[11px] text-amber-300">
      {rotulo}:
      <button type="button" className="underline hover:text-amber-200" onClick={() => onConferir(true)}>entrou</button>
      ·
      <button type="button" className="underline hover:text-amber-200" onClick={() => onConferir(false)}>não entrou</button>
    </span>
  );
}

function ItensEHistorico({ remessa, onConferirBling }: {
  readonly remessa: RemessaComResumo;
  readonly onConferirBling: (itemId: string, eventoId: string | null, entrou: boolean) => void;
}) {
  const nomeDoItem = (itemId: string) => remessa.itens.find(i => i.id === itemId)?.nome ?? 'item';
  return (
    <>
      <section>
        <h4 className="text-xs font-bold text-slate-300 uppercase tracking-wider mb-2">Itens</h4>
        <table className="w-full text-sm">
          <thead className="text-[11px] text-slate-400 uppercase">
            <tr><th className="text-left py-1">Produto</th><th>Env.</th><th>Dev.</th><th>Vend.</th><th>Loja</th><th className="text-right">Atacado</th></tr>
          </thead>
          <tbody>
            {remessa.itens.filter(i => i.enviada > 0).map(item => (
              <tr key={item.id} className="border-t border-white/5 text-center text-slate-300">
                <td className="text-left py-2 text-slate-200">{item.nome}
                  {item.blingSaida === 'indeterminado' && (
                    <ConferirNoBling rotulo="Saída no Bling sem confirmação" onConferir={entrou => onConferirBling(item.id, null, entrou)} />
                  )}
                  {item.blingSaida !== 'lancado' && item.blingSaida !== 'indeterminado' && (
                    <span className="block text-[11px] text-amber-300">{ROTULO_DO_BLING[item.blingSaida]}</span>
                  )}
                  {item.blingFalha && <span className="block text-[11px] text-amber-300">{item.blingFalha}</span>}
                </td>
                <td>{item.enviada}</td><td>{item.devolvida}</td><td>{item.vendida}</td>
                <td className="font-bold text-white">{naLoja(item)}</td>
                <td className="text-right font-mono">{brl(item.precoUnitario)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h4 className="text-xs font-bold text-slate-300 uppercase tracking-wider mb-2">Histórico</h4>
        {remessa.eventos.length === 0 ? <p className="text-sm text-slate-500">Nenhum acerto ainda.</p> : (
          <ul className="space-y-1.5 text-sm">
            {remessa.eventos.map(evento => (
              <li key={evento.id} className="flex flex-wrap justify-between gap-x-3 text-slate-300">
                <span>{diaCurto(evento.data)} · {ROTULO_DO_EVENTO[evento.tipo]}{evento.formaPagamento ? ` (${evento.formaPagamento})` : ''}
                  {evento.tipo === 'devolucao' && ` · ${evento.itens.reduce((s, i) => s + (i.quantidade ?? 0), 0)} pç`}
                </span>
                {evento.valor !== null && <span className="font-mono text-emerald-300">{brl(evento.valor)}</span>}
                {evento.itens.filter(i => i.bling === 'indeterminado').map(i => (
                  <ConferirNoBling key={i.itemId} rotulo={`Movimentação de ${nomeDoItem(i.itemId)} no Bling sem confirmação`}
                    onConferir={entrou => onConferirBling(i.itemId, evento.id, entrou)} />
                ))}
                {evento.itens.filter(i => i.falha).map(i => (
                  <span key={`falha-${i.itemId}`} className="w-full text-xs text-amber-300">{nomeDoItem(i.itemId)}: {i.falha}</span>
                ))}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

interface FormularioDaAcaoProps {
  readonly acao: Acao;
  readonly remessa: RemessaComResumo;
  readonly valor: string;
  readonly setValor: (valor: string) => void;
  readonly forma: string;
  readonly setForma: (forma: string) => void;
  readonly data: string;
  readonly setData: (data: string) => void;
  readonly quantidades: Record<string, number>;
  readonly setQuantidades: React.Dispatch<React.SetStateAction<Record<string, number>>>;
  readonly enviando: boolean;
  readonly desabilitado: boolean;
  readonly onVoltar: () => void;
  readonly onConfirmar: () => void;
}

/** O formulário da ação escolhida: pagamento, conferência ou devolução. */
function FormularioDaAcao(props: FormularioDaAcaoProps) {
  const {
    acao, remessa, valor, setValor, forma, setForma, data, setData,
    quantidades, setQuantidades, enviando, desabilitado, onVoltar, onConfirmar,
  } = props;
  return (
    <section className="rounded-2xl border border-white/10 p-4 space-y-3" aria-label={ROTULO_DA_ACAO[acao]}>
      <h4 className="text-sm font-bold text-white">{ROTULO_DA_ACAO[acao]}</h4>
      {acao === 'pagamento' && (
        <div className="grid grid-cols-3 gap-2">
          <label className="text-xs text-slate-400 col-span-1">Valor (R$)
            <input inputMode="decimal" value={valor} onChange={e => setValor(e.target.value)}
              className="mt-1 w-full px-3 py-2 rounded-xl glass-input text-white outline-none" />
          </label>
          <label className="text-xs text-slate-400">Forma
            <select value={forma} onChange={e => setForma(e.target.value)} className="mt-1 w-full px-3 py-2 rounded-xl glass-input text-white bg-transparent outline-none">
              <option>PIX</option><option>Dinheiro</option><option>Transferência</option><option>Cartão</option><option>Boleto</option>
            </select>
          </label>
          <label className="text-xs text-slate-400">Data
            <input type="date" value={data} onChange={e => setData(e.target.value)} className="mt-1 w-full px-3 py-2 rounded-xl glass-input text-white outline-none" />
          </label>
        </div>
      )}
      {acao !== 'pagamento' && (
        <>
          <p className="text-xs text-slate-400">
            {acao === 'conferencia'
              ? 'Quantas peças de cada item ainda estão na loja? O que não está lá e não voltou conta como vendido.'
              : 'Quantas peças de cada item a loja devolveu? Elas voltam para o estoque.'}
          </p>
          {acao === 'conferencia' && (
            <button type="button" className="text-xs text-blue-300 hover:text-blue-200"
              onClick={() => setQuantidades(Object.fromEntries(remessa.itens.filter(i => i.enviada > 0).map(i => [i.id, 0])))}>Vendeu tudo (nada na loja)</button>
          )}
          <ul className="divide-y divide-white/5">
            {remessa.itens.filter(i => i.enviada > 0).map(item => {
              const max = acao === 'conferencia' ? item.enviada - item.devolvida : naLoja(item);
              return (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="text-slate-200 min-w-0 truncate">{item.nome}<span className="block text-xs text-slate-500">até {max}</span></span>
                  <input type="number" min={0} max={max} aria-label={`${acao === 'conferencia' ? 'Na loja' : 'Devolvido'}: ${item.nome}`}
                    value={quantidades[item.id] ?? 0}
                    onChange={e => setQuantidades(q => ({ ...q, [item.id]: Math.min(max, Math.max(0, Math.floor(Number(e.target.value) || 0))) }))}
                    className="w-16 px-2 py-1 rounded-xl glass-input text-center text-white outline-none" />
                </li>
              );
            })}
          </ul>
        </>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onVoltar} disabled={enviando} className="orbita-chip cursor-pointer">Voltar</button>
        <button type="button" onClick={onConfirmar} disabled={enviando || desabilitado}
          className="orbita-chip cursor-pointer" style={{ background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-fg)' }}>
          {enviando ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Confirmar
        </button>
      </div>
    </section>
  );
}

interface DrawerDaRemessaProps {
  readonly remessa: RemessaComResumo | null;
  readonly onFechar: () => void;
  readonly onAlterada: () => Promise<void>;
}

/** Uma remessa: o que está na loja, quanto já entrou e as ações do acerto. */
export function DrawerDaRemessa({ remessa, onFechar, onAlterada }: DrawerDaRemessaProps) {
  const [acao, setAcao] = useState<Acao | null>(null);
  const [valor, setValor] = useState('');
  const [data, setData] = useState(hoje);
  const [forma, setForma] = useState('PIX');
  const [quantidades, setQuantidades] = useState<Record<string, number>>({});
  const [enviando, setEnviando] = useState(false);
  const [mensagem, setMensagem] = useState<{ tipo: 'erro' | 'aviso' | 'ok'; texto: string } | null>(null);
  const [edicao, setEdicao] = useState<RemessaComResumo | null>(null);

  if (!remessa) return null;
  const { resumo } = remessa;
  const aberta = remessa.situacao === 'aberta';

  const abrir = (proxima: Acao) => {
    setAcao(proxima);
    setMensagem(null);
    setData(hoje());
    setValor(proxima === 'pagamento' && resumo.aReceber > 0 ? resumo.aReceber.toFixed(2) : '');
    // Conferência começa com o que o sistema acha que está na loja; devolução, com zero.
    setQuantidades(Object.fromEntries(remessa.itens.filter(i => i.enviada > 0).map(i => [i.id, proxima === 'conferencia' ? naLoja(i) : 0])));
  };

  const enviar = async (corpo: Record<string, unknown>, sucesso: string) => {
    setEnviando(true);
    setMensagem(null);
    const resposta = await enviarConsignacao(`/api/consignacoes/${remessa.id}`, corpo);
    setEnviando(false);
    if (!resposta.ok) {
      setMensagem({ tipo: 'erro', texto: resposta.erro });
      return;
    }
    const aviso = avisoDoBling(resposta.bling);
    setMensagem(aviso ? { tipo: 'aviso', texto: aviso } : { tipo: 'ok', texto: sucesso });
    setAcao(null);
    await onAlterada();
  };

  const confirmarAcao = () => {
    if (acao === 'pagamento') {
      void enviar({ operacao: 'pagamento', valor: Number(valor.replace(',', '.')), data, formaPagamento: forma }, 'Pagamento registrado no financeiro.');
      return;
    }
    if (acao === 'conferencia') {
      // A conferência é da loja inteira: cada item com o que foi contado lá.
      const itens = remessa.itens.filter(i => i.enviada > 0).map(i => ({ itemId: i.id, quantidade: quantidades[i.id] ?? naLoja(i) }));
      void enviar({ operacao: 'conferencia', data, itens }, 'Conferência registrada. O vendido foi recalculado.');
      return;
    }
    if (acao === 'devolucao') {
      const itens = remessa.itens.filter(i => (quantidades[i.id] ?? 0) > 0).map(i => ({ itemId: i.id, quantidade: quantidades[i.id] }));
      void enviar({ operacao: 'devolucao', data, itens }, 'Devolução registrada. O estoque voltou.');
    }
  };

  const devolucaoVazia = acao === 'devolucao' && !remessa.itens.some(i => (quantidades[i.id] ?? 0) > 0);
  const pagamentoInvalido = acao === 'pagamento' && !(Number(valor.replace(',', '.')) > 0);

  return (
    <Modal
      aberto
      onAbertoChange={aberto => { if (!aberto) onFechar(); }}
      tamanho="drawer"
      eyebrow={`Consignação nº ${remessa.numero}`}
      titulo={remessa.cliente.nome}
      descricao={`Enviada em ${diaCurto(remessa.criadoEm)}${remessa.prazoAcerto ? ` · acertar até ${diaCurto(remessa.prazoAcerto)}` : ''}`}
      descricaoOculta={false}
    >
      <div className="space-y-5">
        {resumo.vencida && (
          <p className="text-sm text-amber-300 flex items-center gap-2"><AlertTriangle className="w-4 h-4" /> Prazo de acerto vencido.</p>
        )}
        {resumo.pendenciasNoBling > 0 && (
          <div className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-2xl p-3 space-y-2">
            <p className="flex items-start gap-2"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              {resumo.pendenciasNoBling} lançamento(s) de estoque não confirmados no Bling.
              {resumo.indeterminadosNoBling > 0 && ' Os sem confirmação podem ter entrado: confira no Bling e marque "entrou" ou "não entrou" em cada um.'}
            </p>
            <button type="button" disabled={enviando} onClick={() => { void enviar({ operacao: 'reenviar_bling' }, 'Lançamentos reenviados ao Bling.'); }}
              className="orbita-chip cursor-pointer">Reenviar pendentes e recusados</button>
          </div>
        )}
        {remessa.itens.filter(i => i.enviada > 0 && i.blingSaida === 'lancado' && !i.blingDepositoId).map(i => (
          <div key={i.id} className="text-xs text-amber-300 space-y-1">
            <p>{i.nome}: o envio antigo não registrou o depósito. Confira no Bling se a saída foi feita no depósito atualmente ativo antes de confirmar.</p>
            <button type="button" disabled={enviando} className="orbita-chip cursor-pointer"
              onClick={() => { void enviar({ operacao: 'confirmar_deposito', itemId: i.id }, 'Depósito original confirmado.'); }}>Conferi o depósito original de {i.nome}</button>
          </div>
        ))}

        <div className="grid grid-cols-2 gap-2">
          <Indicador rotulo="A receber (vendido)" valor={brl(resumo.aReceber)} destaque={resumo.aReceber > 0} />
          <Indicador rotulo="Recebido" valor={brl(resumo.recebido)} />
          <Indicador rotulo={`Na loja (${resumo.pecasNaLoja} pç)`} valor={brl(resumo.valorNaLoja)} />
          <Indicador rotulo="Vendido" valor={brl(resumo.valorVendido)} />
        </div>
        <p className="text-xs text-slate-500">
          O vendido vem da última conferência{resumo.ultimaConferencia ? ` (${diaCurto(resumo.ultimaConferencia)})` : ' — ainda não houve nenhuma'}.
          Ainda em aberto, se tudo o que está na loja vender: {brl(resumo.emAberto)}.
        </p>

        {mensagem && (
          <p className={`text-sm flex items-start gap-2 ${mensagem.tipo === 'erro' ? 'text-rose-400' : mensagem.tipo === 'aviso' ? 'text-amber-300' : 'text-emerald-300'}`}>
            {mensagem.tipo === 'ok' ? <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" /> : <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />}
            {mensagem.texto}
          </p>
        )}

        {aberta && acao === null && (
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={enviando || !podeEditarRemessa(remessa)}
              onClick={() => setEdicao(remessa)} className="orbita-chip cursor-pointer">Editar consignação</button>
            {(Object.keys(ROTULO_DA_ACAO) as Acao[]).map(id => (
              <button key={id} type="button" onClick={() => abrir(id)} className="orbita-chip cursor-pointer">{ROTULO_DA_ACAO[id]}</button>
            ))}
            {resumo.pecasNaLoja === 0 && resumo.aReceber === 0 && (
              <button type="button" disabled={enviando} onClick={() => { void enviar({ operacao: 'encerrar' }, 'Remessa encerrada.'); }}
                className="orbita-chip cursor-pointer">Encerrar remessa</button>
            )}
          </div>
        )}
        {aberta && !podeEditarRemessa(remessa) && (
          <p className="text-xs text-slate-400">Edição bloqueada: esta consignação já recebeu pagamento.</p>
        )}

        {acao !== null && (
          <FormularioDaAcao
            acao={acao} remessa={remessa} valor={valor} setValor={setValor} forma={forma} setForma={setForma}
            data={data} setData={setData} quantidades={quantidades} setQuantidades={setQuantidades}
            enviando={enviando} desabilitado={devolucaoVazia || pagamentoInvalido}
            onVoltar={() => setAcao(null)} onConfirmar={confirmarAcao}
          />
        )}

        <ItensEHistorico
          remessa={remessa}
          onConferirBling={(itemId, eventoId, entrou) => {
            void enviar({ operacao: 'conferir_bling', itemId, eventoId, entrou },
              entrou ? 'Marcado como lançado no Bling.' : 'Marcado como não lançado: use "Reenviar" para lançar.');
          }}
        />
        {edicao && (
          <NovaRemessaModal aberto remessa={edicao} onAbertoChange={aberto => { if (!aberto) setEdicao(null); }}
            onCriada={aviso => {
              setMensagem(aviso ? { tipo: 'aviso', texto: aviso } : { tipo: 'ok', texto: 'Consignação atualizada.' });
              void onAlterada();
            }} />
        )}
      </div>
    </Modal>
  );
}
