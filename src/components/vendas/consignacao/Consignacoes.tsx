'use client';

import { useState } from 'react';
import { AlertTriangle, Plus, RefreshCw } from 'lucide-react';

import { AbasDeVisao } from '@/components/ui/AbasDeVisao';
import { integracaoBloqueada } from '@/lib/consignacao/resumoDaRemessa';

import { brl, diaCurto, useConsignacoes, type RemessaComResumo } from './apiDaConsignacao';
import { DrawerDaRemessa } from './DrawerDaRemessa';
import { NovaRemessaModal } from './NovaRemessaModal';

type Visao = 'abertas' | 'bloqueadas' | 'encerradas';

function Total({ rotulo, valor, ajuda }: { rotulo: string; valor: string; ajuda: string }) {
  return (
    <div className="rounded-2xl p-4" style={{ background: 'var(--chip)', border: '1px solid var(--line)' }} title={ajuda}>
      <p className="text-xs uppercase tracking-wider" style={{ color: 'var(--txt2)' }}>{rotulo}</p>
      <p className="text-2xl font-bold" style={{ color: 'var(--txt)' }}>{valor}</p>
    </div>
  );
}

/**
 * Consignações: mercadoria que está nas lojas parceiras e o dinheiro que ainda
 * vai entrar. Fica dentro de Vendas & Pedidos, ao lado dos pedidos.
 */
export function Consignacoes({ organizacaoId }: { readonly organizacaoId: string | null }) {
  const { remessas, erro, carregando, recarregar } = useConsignacoes(organizacaoId);
  const [visao, setVisao] = useState<Visao | null>(null);
  const [novaAberta, setNovaAberta] = useState(false);
  const [selecionadaId, setSelecionadaId] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const lista = remessas ?? [];
  const abertas = lista.filter(r => r.situacao === 'aberta' && !integracaoBloqueada(r));
  const bloqueadas = lista.filter(r => r.situacao === 'aberta' && integracaoBloqueada(r));
  const encerradas = lista.filter(r => r.situacao === 'encerrada');
  const ativa = visao ?? (abertas.length === 0 && bloqueadas.length > 0 ? 'bloqueadas' : 'abertas');
  const visiveis = ativa === 'abertas' ? abertas : ativa === 'bloqueadas' ? bloqueadas : encerradas;
  const selecionada = lista.find(r => r.id === selecionadaId) ?? null;
  const soma = (campo: keyof RemessaComResumo['resumo']) =>
    abertas.reduce((total, r) => total + Number(r.resumo[campo]), 0);

  return (
    <section className="flex flex-col gap-4" aria-label="Consignações">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <AbasDeVisao
          rotulo="Remessas abertas ou encerradas"
          abas={[
            { id: 'abertas', rotulo: `Na loja (${abertas.length})` },
            { id: 'bloqueadas', rotulo: `Com erro (${bloqueadas.length})` },
            { id: 'encerradas', rotulo: `Encerradas (${encerradas.length})` },
          ]}
          ativa={ativa}
          onMudar={setVisao}
        />
        <div className="flex gap-2">
          <button type="button" onClick={() => { void recarregar(); }} className="orbita-chip cursor-pointer" disabled={carregando}>
            <RefreshCw className={`w-4 h-4 ${carregando ? 'animate-spin' : ''}`} /> Atualizar
          </button>
          <button type="button" onClick={() => setNovaAberta(true)} className="orbita-acao"
            style={{ background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-fg)' }}>
            <Plus className="w-4 h-4" /> Nova consignação
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Total rotulo="A receber" valor={brl(soma('aReceber'))} ajuda="O que as lojas já venderam (pela última conferência) e ainda não pagaram." />
        <Total rotulo="Mercadoria nas lojas" valor={brl(soma('valorNaLoja'))} ajuda="Peças que ainda estão nas lojas, a preço de atacado." />
        <Total rotulo="Recebido" valor={brl(soma('recebido'))} ajuda="Pagamentos das remessas abertas. Cada um já está no financeiro." />
      </div>

      {aviso && <p className="text-sm text-amber-300 flex items-start gap-2"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />{aviso}</p>}
      {erro && <p className="text-sm text-rose-400">{erro}</p>}

      <div className="rounded-2xl overflow-x-auto" style={{ border: '1px solid var(--line)' }}>
        <table className="w-full text-sm">
          <thead className="text-xs uppercase" style={{ color: 'var(--txt2)' }}>
            <tr>
              <th className="text-left p-3">Nº</th><th className="text-left p-3">Loja</th><th className="p-3">Enviada</th>
              <th className="p-3">Na loja</th><th className="p-3 text-right">Recebido</th><th className="p-3 text-right">A receber</th><th className="p-3">Situação</th>
            </tr>
          </thead>
          <tbody>
            {visiveis.length === 0 && (
              <tr><td colSpan={7} className="p-6 text-center" style={{ color: 'var(--txt2)' }}>
                {remessas === null ? 'Carregando…' : ativa === 'abertas' ? 'Nenhuma mercadoria em consignação agora.' : ativa === 'bloqueadas' ? 'Nenhuma consignação com erro.' : 'Nenhuma remessa encerrada.'}
              </td></tr>
            )}
            {visiveis.map(r => (
              <tr key={r.id} onClick={() => setSelecionadaId(r.id)} className="cursor-pointer hover:bg-white/[0.04]" style={{ borderTop: '1px solid var(--line)', color: 'var(--txt)' }}>
                <td className="p-3 font-mono">#{r.numero}</td>
                <td className="p-3">
                  <button type="button" className="text-left font-medium hover:underline" onClick={() => setSelecionadaId(r.id)}>{r.cliente.nome}</button>
                </td>
                <td className="p-3 text-center">{diaCurto(r.criadoEm)}</td>
                <td className="p-3 text-center">{r.resumo.pecasNaLoja} pç · {brl(r.resumo.valorNaLoja)}</td>
                <td className="p-3 text-right font-mono">{brl(r.resumo.recebido)}</td>
                <td className="p-3 text-right font-mono font-bold">{brl(r.resumo.aReceber)}</td>
                <td className="p-3 text-center">
                  <div className="flex flex-wrap justify-center gap-1">
                    {r.situacao === 'encerrada' && <span className="text-xs px-2 py-0.5 rounded-lg bg-white/10">Encerrada</span>}
                    {r.resumo.vencida && <span className="text-xs px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-300">Vencida</span>}
                    {integracaoBloqueada(r) && <span className="text-xs px-2 py-0.5 rounded-lg bg-rose-500/15 text-rose-300">Erro: não concluída</span>}
                    {r.situacao === 'aberta' && !r.resumo.vencida && r.resumo.pendenciasNoBling === 0 && (
                      <span className="text-xs" style={{ color: 'var(--txt2)' }}>{r.prazoAcerto ? `até ${diaCurto(r.prazoAcerto)}` : 'aberta'}</span>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {novaAberta && <NovaRemessaModal
        aberto
        onAbertoChange={setNovaAberta}
        onCriada={mensagem => { setAviso(mensagem); setVisao('abertas'); void recarregar(); }}
        onFalha={mensagem => { setAviso(mensagem); setVisao('bloqueadas'); void recarregar(); }}
      />}
      <DrawerDaRemessa key={selecionadaId ?? 'fechada'} remessa={selecionada} onFechar={() => setSelecionadaId(null)} onAlterada={recarregar} />
    </section>
  );
}
