'use client';

import { useId, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';

interface CampoDeBuscaProps<T> {
  readonly rotulo: string;
  readonly placeholder: string;
  readonly texto: string;
  readonly onTextoChange: (texto: string) => void;
  readonly resultados: readonly T[];
  readonly chave: (item: T) => string;
  readonly renderItem: (item: T) => ReactNode;
  readonly onEscolher: (item: T) => void;
  /** Item visível mas não escolhível (ex.: produto sem estoque). */
  readonly desabilitado?: (item: T) => boolean;
  /** Mostra a lista mesmo sem texto (ex.: clientes recentes). */
  readonly abrirSemTexto?: boolean;
  readonly vazio?: ReactNode;
  /** Botão ao lado do campo (ex.: "+ Novo contato"). */
  readonly acao?: ReactNode;
}

/**
 * Campo de busca com lista de sugestões, no padrão combobox: digita, as setas
 * andam pela lista, Enter escolhe, Esc fecha. Sem dependência nova.
 */
export function CampoDeBusca<T>(props: CampoDeBuscaProps<T>) {
  const {
    rotulo, placeholder, texto, onTextoChange, resultados, chave, renderItem, onEscolher,
    desabilitado = () => false, abrirSemTexto = false, vazio, acao,
  } = props;
  const id = useId();
  const listaId = `${id}-lista`;
  const [aberto, setAberto] = useState(false);
  const [ativo, setAtivo] = useState(0);

  const temTexto = texto.trim().length > 0;
  const mostrarLista = aberto && (temTexto || abrirSemTexto);
  const indice = Math.min(ativo, Math.max(0, resultados.length - 1));

  const escolher = (item: T) => {
    if (desabilitado(item)) return;
    onEscolher(item);
    setAtivo(0);
  };

  const onKeyDown = (evento: React.KeyboardEvent<HTMLInputElement>) => {
    if (evento.key === 'ArrowDown') {
      evento.preventDefault();
      setAberto(true);
      setAtivo((i) => Math.min(i + 1, resultados.length - 1));
    } else if (evento.key === 'ArrowUp') {
      evento.preventDefault();
      setAtivo((i) => Math.max(i - 1, 0));
    } else if (evento.key === 'Enter') {
      const item = resultados[indice];
      if (mostrarLista && item !== undefined) {
        evento.preventDefault();
        escolher(item);
      }
    } else if (evento.key === 'Escape' && mostrarLista) {
      evento.preventDefault();
      evento.stopPropagation();
      setAberto(false);
    }
  };

  return (
    <div className="relative">
      <label htmlFor={id} className="text-xs font-bold text-slate-300 uppercase tracking-wider block mb-1.5">{rotulo}</label>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <input
            id={id}
            type="text"
            role="combobox"
            aria-expanded={mostrarLista}
            aria-controls={listaId}
            aria-autocomplete="list"
            aria-activedescendant={mostrarLista && resultados.length > 0 ? `${listaId}-${indice}` : undefined}
            autoComplete="off"
            placeholder={placeholder}
            className="w-full pl-11 pr-4 py-2.5 rounded-2xl glass-input text-sm outline-none font-medium text-white placeholder:text-slate-500"
            value={texto}
            onChange={(e) => { onTextoChange(e.target.value); setAberto(true); setAtivo(0); }}
            onFocus={() => setAberto(true)}
            onBlur={() => setAberto(false)}
            onKeyDown={onKeyDown}
          />
          <Search className="w-4 h-4 text-slate-400 absolute left-4 top-3" />
        </div>
        {acao}
      </div>

      {mostrarLista && (
        <div
          id={listaId}
          aria-label={rotulo}
          className="mt-2 border border-white/10 rounded-2xl max-h-64 overflow-y-auto bg-slate-900/95 backdrop-blur-xl shadow-2xl absolute z-20 w-full custom-scrollbar"
        >
          {resultados.length === 0 ? (
            <p className="p-3 text-sm text-slate-400">{vazio ?? 'Nada encontrado.'}</p>
          ) : resultados.map((item, i) => {
            const bloqueado = desabilitado(item);
            return (
              <button
                type="button"
                key={chave(item)}
                id={`${listaId}-${i}`}
                tabIndex={-1}
                disabled={bloqueado}
                aria-current={i === indice || undefined}
                // mousedown, não click: o blur do campo fecharia a lista antes do click.
                onMouseDown={(e) => { e.preventDefault(); escolher(item); }}
                onMouseEnter={() => setAtivo(i)}
                className={`block w-full text-left p-3 border-b border-white/5 text-sm transition-colors ${bloqueado ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'} ${i === indice ? 'bg-white/[0.07]' : ''}`}
              >
                {renderItem(item)}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
