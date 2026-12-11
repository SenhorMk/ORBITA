'use client';

import { useEffect, useState, useDeferredValue, useRef, type Dispatch, type SetStateAction } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Plus, Trash2, UserPlus, X } from 'lucide-react';

import { Modal, RodapeDeModal } from '@/components/ui/modal';
import { ClienteEditModal } from '@/components/ClienteEditModal';
import { loadManualOrderFormData, type ClienteOption, type ProdutoOption } from '@/components/ManualOrderModal';
import type { Cliente } from '@/types';
import type { Remessa } from '@/lib/consignacao/resumoDaRemessa';

import { CampoDeBusca } from '../CampoDeBusca';
import { buscarClientes, buscarProdutosDoPedido, disponivelDoProduto } from '../buscaDoPedido';
import { avisoDoBling, brl, enviarConsignacao } from './apiDaConsignacao';

interface ItemDaRemessaNova {
  readonly produtoId: string;
  readonly nome: string;
  readonly precoCadastro: number;
  readonly disponivel: number;
  quantidade: number;
  /** null = segue o desconto de atacado geral. */
  precoManual: number | null;
}

const CHAVE_DESCONTO = 'orbita.consignacao.descontoAtacado';

function daquiA(dias: number): string {
  const data = new Date(Date.now() + dias * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(data);
}

function precoDeAtacado(preco: number, descontoPct: number): number {
  return Math.round(preco * (1 - descontoPct / 100) * 100) / 100;
}

interface CampoDaLojaProps {
  readonly cliente: ClienteOption | null;
  readonly clientes: readonly ClienteOption[];
  readonly texto: string;
  readonly setTexto: (texto: string) => void;
  readonly textoAdiado: string;
  readonly escolher: (clienteId: string) => void;
  readonly onNovoContato: () => void;
}

/** A loja parceira: busca com sugestões, ou a escolhida com o botão de trocar. */
function CampoDaLoja({ cliente, clientes, texto, setTexto, textoAdiado, escolher, onNovoContato }: CampoDaLojaProps) {
  return cliente ? (
      <div>
        <span className="text-xs font-bold text-slate-300 uppercase tracking-wider block mb-1.5">Loja parceira</span>
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl glass-input">
          <p className="text-sm font-medium text-white truncate">{cliente.nome}</p>
          <button type="button" onClick={() => escolher('')} className="text-slate-400 hover:text-white p-1 rounded-lg" aria-label="Trocar loja">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    ) : (
      <CampoDeBusca
        rotulo="Loja parceira"
        placeholder="Nome, CPF/CNPJ ou telefone..."
        texto={texto}
        onTextoChange={setTexto}
        resultados={buscarClientes(textoAdiado, clientes)}
        chave={c => c.id}
        abrirSemTexto
        onEscolher={c => { escolher(c.id); setTexto(''); }}
        renderItem={c => (
          <div>
            <p className="font-medium text-slate-200">{c.nome}</p>
            {(c.cpf_cnpj || c.telefone) && <p className="text-xs text-slate-500">{[c.cpf_cnpj, c.telefone].filter(Boolean).join(' · ')}</p>}
          </div>
        )}
        acao={
          <button type="button" onClick={onNovoContato} className="orbita-chip cursor-pointer whitespace-nowrap">
            <UserPlus className="w-4 h-4" />
            Novo contato
          </button>
        }
      />
    );
}

interface TabelaDaRemessaNovaProps {
  readonly itens: readonly ItemDaRemessaNova[];
  readonly precoDe: (item: ItemDaRemessaNova) => number;
  readonly alterar: (produtoId: string, mudanca: Partial<ItemDaRemessaNova>) => void;
  readonly remover: (produtoId: string) => void;
}

/** Itens que vão para a loja, com quantidade e preço de atacado editáveis. */
function TabelaDaRemessaNova({ itens, precoDe, alterar, remover }: TabelaDaRemessaNovaProps) {
  return (
    <div className="border border-white/10 rounded-2xl overflow-hidden">
      {itens.length === 0 ? (
        <p className="p-4 text-sm text-slate-400 flex items-center gap-2"><Plus className="w-4 h-4" /> Busque os produtos que vão para a loja.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-xs text-slate-400 uppercase">
            <tr><th className="text-left p-3">Produto</th><th className="p-3">Qtd.</th><th className="p-3">Preço atacado</th><th className="p-3 text-right">Subtotal</th><th className="p-3"><span className="sr-only">Remover</span></th></tr>
          </thead>
          <tbody>
            {itens.map(item => (
              <tr key={item.produtoId} className="border-t border-white/5">
                <td className="p-3 text-slate-200">{item.nome}<span className="block text-xs text-slate-500">máx. {item.disponivel}</span></td>
                <td className="p-3 text-center">
                  <input
                    type="number" min={1} max={item.disponivel}
                    aria-label={`Quantidade de ${item.nome}`}
                    value={item.quantidade}
                    onChange={e => alterar(item.produtoId, { quantidade: Math.min(item.disponivel, Math.max(0, Math.floor(Number(e.target.value) || 0))) })}
                    className="w-16 px-2 py-1 rounded-xl glass-input text-center text-white outline-none"
                  />
                </td>
                <td className="p-3 text-center">
                  <input
                    type="number" min={0} step="0.01"
                    aria-label={`Preço de atacado de ${item.nome}`}
                    value={precoDe(item)}
                    onChange={e => alterar(item.produtoId, { precoManual: Math.max(0, Number(e.target.value) || 0) })}
                    className="w-24 px-2 py-1 rounded-xl glass-input text-center text-white outline-none"
                  />
                </td>
                <td className="p-3 text-right font-mono text-slate-200">{brl(item.quantidade * precoDe(item))}</td>
                <td className="p-3 text-right">
                  <button type="button" onClick={() => remover(item.produtoId)}
                    className="text-rose-400 hover:text-rose-300 p-1.5 rounded-lg" aria-label={`Remover ${item.nome}`}>
                    <Trash2 className="w-4 h-4" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Desconto de atacado (lembrado entre remessas) e prazo de acerto. */
function CondicoesDaRemessa({ descontoPct, setDescontoPct, prazo, setPrazo }: {
  readonly descontoPct: number;
  readonly setDescontoPct: (valor: number) => void;
  readonly prazo: string;
  readonly setPrazo: (valor: string) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-4">
      <div>
        <label htmlFor="consignacao-desconto" className="text-xs font-bold text-slate-300 uppercase tracking-wider block mb-1.5">Desconto de atacado (%)</label>
        <input
          id="consignacao-desconto"
          type="number"
          min={0}
          max={99}
          className="w-full px-4 py-2.5 rounded-2xl glass-input text-sm outline-none font-medium text-white"
          value={descontoPct}
          onChange={e => setDescontoPct(Math.min(99, Math.max(0, Number(e.target.value) || 0)))}
        />
      </div>
      <div>
        <label htmlFor="consignacao-prazo" className="text-xs font-bold text-slate-300 uppercase tracking-wider block mb-1.5">Acertar até</label>
        <input
          id="consignacao-prazo"
          type="date"
          className="w-full px-4 py-2.5 rounded-2xl glass-input text-sm outline-none font-medium text-white"
          value={prazo}
          onChange={e => setPrazo(e.target.value)}
        />
      </div>
    </div>
  );
}

/** Busca de produto com preço de cadastro, de atacado e saldo. */
function BuscaDeProdutoDaRemessa({ produtos, texto, setTexto, textoAdiado, descontoPct, adicionar }: {
  readonly produtos: readonly ProdutoOption[];
  readonly texto: string;
  readonly setTexto: (texto: string) => void;
  readonly textoAdiado: string;
  readonly descontoPct: number;
  readonly adicionar: (produto: ProdutoOption) => void;
}) {
  return (
    <CampoDeBusca
      rotulo="Adicionar produto"
      placeholder="Parte do nome ou SKU..."
      texto={texto}
      onTextoChange={setTexto}
      resultados={buscarProdutosDoPedido(textoAdiado, produtos)}
      chave={p => p.id}
      desabilitado={p => disponivelDoProduto(p) <= 0}
      onEscolher={adicionar}
      vazio="Nenhum produto ativo parecido."
      renderItem={p => {
        const disponivel = disponivelDoProduto(p);
        return (
          <div className="flex justify-between items-center gap-3">
            <div className="min-w-0">
              <p className="font-medium text-slate-200 truncate">{p.nome}</p>
              <p className="text-xs text-slate-500">SKU: {p.codigo || 'N/A'} · cadastro {brl(Number(p.preco))} · atacado {brl(precoDeAtacado(Number(p.preco), descontoPct))}</p>
            </div>
            <span className={`text-xs font-bold px-2 py-0.5 rounded-lg shrink-0 ${disponivel > 0 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'}`}>
              {disponivel > 0 ? `${disponivel} disp.` : 'sem estoque'}
            </span>
          </div>
        );
      }}
    />
  );
}

interface NovaRemessaModalProps {
  readonly aberto: boolean;
  readonly onAbertoChange: (aberto: boolean) => void;
  readonly onCriada: (aviso: string | null) => void;
  readonly remessa?: Remessa;
  readonly onFalha?: (mensagem: string) => void;
}

function useCatalogoDaRemessa(aberto: boolean, remessa: Remessa | undefined,
  setClientes: Dispatch<SetStateAction<ClienteOption[]>>, setProdutos: Dispatch<SetStateAction<ProdutoOption[]>>,
  setItens: Dispatch<SetStateAction<ItemDaRemessaNova[]>>, setErro: Dispatch<SetStateAction<string | null>>) {
  useEffect(() => {
    if (!aberto) return;
    let vivo = true;
    loadManualOrderFormData(v => {
      if (vivo) setClientes(remessa && !v.some(c => c.id === remessa.cliente.id)
        ? [...v, { ...remessa.cliente, bling_id: '' }] : v);
    }, v => {
      if (!vivo) return;
      const comEstoqueDaRemessa = v.map(p => ({ ...p,
        estoque: disponivelDoProduto(p) + (remessa?.itens.find(i => i.produtoId === p.id)?.enviada ?? 0), estoque_reservado: 0,
      }));
      setProdutos(comEstoqueDaRemessa);
      if (remessa) setItens(atuais => atuais.map(i => {
        const p = comEstoqueDaRemessa.find(p => p.id === i.produtoId);
        return p ? { ...i, disponivel: disponivelDoProduto(p) } : i;
      }));
    }).catch(() => { if (vivo) setErro('Não foi possível carregar clientes e produtos.'); });
    return () => { vivo = false; };
  }, [aberto, remessa, setClientes, setProdutos, setItens, setErro]);
}

/**
 * Nova remessa em consignação: a loja leva a mercadoria agora e paga depois,
 * pelo preço de atacado. O estoque sai na hora (ORBITA e Bling); o financeiro
 * só recebe quando a loja pagar.
 */
export function NovaRemessaModal({ aberto, onAbertoChange, onCriada, remessa, onFalha }: NovaRemessaModalProps) {
  const [chave, setChave] = useState(() => crypto.randomUUID());
  const [clientes, setClientes] = useState<ClienteOption[]>(remessa ? [{ ...remessa.cliente, bling_id: '' }] : []);
  const [produtos, setProdutos] = useState<ProdutoOption[]>([]);
  const [clienteId, setClienteId] = useState(remessa?.cliente.id ?? '');
  const [textoCliente, setTextoCliente] = useState('');
  const [textoProduto, setTextoProduto] = useState('');
  const [itens, setItens] = useState<ItemDaRemessaNova[]>(() => remessa?.itens.filter(i => i.enviada > 0).map(i => ({
    produtoId: i.produtoId, nome: i.nome, precoCadastro: i.precoUnitario, disponivel: i.enviada,
    quantidade: i.enviada, precoManual: i.precoUnitario,
  })) ?? []);
  const [descontoPct, setDescontoPct] = useState<number>(() => {
    if (remessa) return 0;
    const salvo = Number(globalThis.localStorage?.getItem(CHAVE_DESCONTO) ?? '');
    return Number.isFinite(salvo) && salvo > 0 && salvo < 100 ? salvo : 0;
  });
  const [prazo, setPrazo] = useState(() => remessa ? remessa.prazoAcerto ?? '' : daquiA(30));
  const [observacao, setObservacao] = useState(remessa?.observacao ?? '');
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [bloqueada, setBloqueada] = useState(false);
  const mensagemRef = useRef<HTMLDivElement>(null);
  const [enviando, setEnviando] = useState(false);
  const [novoContatoAberto, setNovoContatoAberto] = useState(false);
  const textoClienteAdiado = useDeferredValue(textoCliente);
  const textoProdutoAdiado = useDeferredValue(textoProduto);

  useEffect(() => { if (erro || aviso) mensagemRef.current?.focus(); }, [erro, aviso]);

  useCatalogoDaRemessa(aberto, remessa, setClientes, setProdutos, setItens, setErro);

  const cliente = clientes.find(c => c.id === clienteId) ?? null;
  const precoDe = (item: ItemDaRemessaNova) => item.precoManual ?? precoDeAtacado(item.precoCadastro, descontoPct);
  const total = itens.reduce((soma, item) => soma + item.quantidade * precoDe(item), 0);
  const pecas = itens.reduce((soma, item) => soma + item.quantidade, 0);

  const adicionar = (produto: ProdutoOption) => {
    const disponivel = disponivelDoProduto(produto);
    if (disponivel <= 0) return;
    setItens(atuais => atuais.some(i => i.produtoId === produto.id)
      ? atuais.map(i => i.produtoId === produto.id ? { ...i, quantidade: Math.min(i.quantidade + 1, i.disponivel) } : i)
      : [...atuais, { produtoId: produto.id, nome: produto.nome, precoCadastro: Number(produto.preco), disponivel, quantidade: 1, precoManual: null }]);
    setTextoProduto('');
  };

  const alterar = (produtoId: string, mudanca: Partial<ItemDaRemessaNova>) =>
    setItens(atuais => atuais.map(i => i.produtoId === produtoId ? { ...i, ...mudanca } : i));

  const limpar = () => {
    setClienteId(''); setItens([]); setObservacao(''); setPrazo(daquiA(30)); setErro(null); setAviso(null); setChave(crypto.randomUUID()); setBloqueada(false);
  };

  const enviar = async () => {
    setErro(null);
    setAviso(null);
    if (remessa && clienteId === remessa.cliente.id && (prazo || null) === remessa.prazoAcerto
      && (observacao.trim() || null) === (remessa.observacao?.trim() || null)
      && itens.length === remessa.itens.filter(i => i.enviada > 0).length
      && itens.every(i => remessa.itens.some(original => original.produtoId === i.produtoId
        && original.enviada === i.quantidade && original.precoUnitario === precoDe(i)))) {
      setAviso('Nenhuma alteração para salvar.');
      return;
    }
    setEnviando(true);
    if (descontoPct > 0) globalThis.localStorage?.setItem(CHAVE_DESCONTO, String(descontoPct));
    const resposta = await enviarConsignacao(remessa ? `/api/consignacoes/${remessa.id}` : '/api/consignacoes', {
      ...(remessa ? { operacao: 'editar', revisao: remessa.revisao ?? 0 } : { chave }),
      clienteId,
      observacao: observacao.trim() || undefined,
      prazoAcerto: prazo || null,
      itens: itens.map(i => ({ produtoId: i.produtoId, quantidade: i.quantidade, precoUnitario: precoDe(i) })),
    });
    setEnviando(false);
    if (!resposta.ok) {
      setErro(resposta.erro);
      if (resposta.integracaoBloqueada) setBloqueada(true);
      onFalha?.(resposta.erro);
      return;
    }
    limpar();
    onAbertoChange(false);
    onCriada(avisoDoBling(resposta.bling));
  };

  const selecionarContatoNovo = async (novo: Cliente) => {
    const lista = await loadManualOrderFormData(setClientes, setProdutos).catch(() => [] as ClienteOption[]);
    const achado = lista.find(c => (novo.id && c.id === novo.id) || (novo.bling_id && c.bling_id === novo.bling_id));
    if (achado) setClienteId(achado.id);
  };

  const invalido = !clienteId || itens.length === 0 || itens.some(i => i.quantidade < 1 || i.quantidade > i.disponivel || precoDe(i) < 0);

  return (
    <Modal
      aberto={aberto}
      onAbertoChange={onAbertoChange}
      tamanho="lg"
      eyebrow="Consignação"
      titulo={remessa ? 'Editar consignação' : 'Nova remessa em consignação'}
      descricao={remessa ? 'Confira os dados e os itens. A edição fica bloqueada após o primeiro pagamento.' : 'A mercadoria sai do estoque agora; o valor só entra no financeiro quando a loja pagar.'}
      descricaoOculta={false}
      rodape={
        <RodapeDeModal
          esquerda={<span className="text-sm text-slate-400">{pecas} peça(s) · <strong className="text-white">{brl(total)}</strong> a preço de atacado</span>}
          secundaria={<button type="button" onClick={() => onAbertoChange(false)} disabled={enviando} className="orbita-chip cursor-pointer">{bloqueada ? 'Fechar' : 'Cancelar'}</button>}
          primaria={
            <button
              type="button"
              onClick={() => { void enviar(); }}
              disabled={enviando || invalido || bloqueada}
              className="orbita-chip cursor-pointer"
              style={{ background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              {enviando ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              {remessa ? 'Salvar alterações' : 'Enviar para a loja'}
            </button>
          }
        />
      }
    >
      {erro && (
        <div ref={mensagemRef} role="alert" tabIndex={-1} className="bg-rose-500/10 text-rose-400 p-4 rounded-2xl flex items-start gap-2 text-sm border border-rose-500/20 mb-5">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span className="mt-0.5">{erro}</span>
        </div>
      )}
      {aviso && <div ref={mensagemRef} tabIndex={-1} className="text-sm text-slate-300 mb-5"><output>{aviso}</output></div>}

      <div className="space-y-5">
        <CampoDaLoja
          cliente={cliente}
          clientes={clientes}
          texto={textoCliente}
          setTexto={setTextoCliente}
          textoAdiado={textoClienteAdiado}
          escolher={setClienteId}
          onNovoContato={() => setNovoContatoAberto(true)}
        />

        <CondicoesDaRemessa descontoPct={descontoPct} setDescontoPct={setDescontoPct} prazo={prazo} setPrazo={setPrazo} />

        <BuscaDeProdutoDaRemessa produtos={produtos} texto={textoProduto} setTexto={setTextoProduto}
          textoAdiado={textoProdutoAdiado} descontoPct={descontoPct} adicionar={adicionar} />

        <TabelaDaRemessaNova
          itens={itens}
          precoDe={precoDe}
          alterar={alterar}
          remover={produtoId => setItens(atuais => atuais.filter(i => i.produtoId !== produtoId))}
        />

        <div>
          <label htmlFor="consignacao-observacao" className="text-xs font-bold text-slate-300 uppercase tracking-wider block mb-1.5">Observação</label>
          <textarea
            id="consignacao-observacao" rows={2} maxLength={500}
            className="w-full px-4 py-2.5 rounded-2xl glass-input text-sm outline-none resize-none font-medium text-white placeholder:text-slate-500"
            placeholder="Combinado com a loja, comissão, etc."
            value={observacao}
            onChange={e => setObservacao(e.target.value)}
          />
        </div>
      </div>

      {novoContatoAberto && (
        <ClienteEditModal isOpen cliente={null} onClose={() => setNovoContatoAberto(false)} onSave={novo => { void selecionarContatoNovo(novo); }} />
      )}
    </Modal>
  );
}
