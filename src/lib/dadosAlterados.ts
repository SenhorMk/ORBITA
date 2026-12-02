'use client';

import { useEffect, useRef } from 'react';

/**
 * Aviso, dentro da página, de que dados mudaram por um caminho que a tela não
 * acompanha (o Assistente ORBITA confirmando uma ação, por exemplo). Quem mostra
 * esses dados relê na hora, sem F5 e sem esperar a próxima atualização periódica.
 *
 * Só carrega QUAIS áreas mudaram, nunca dados: cada tela relê da sua própria
 * rota, com o seu escopo.
 */
export type AreaDosDados = 'painel' | 'financeiro';

const EVENTO = 'orbita:dados-alterados';

export function avisarDadosAlterados(areas: readonly AreaDosDados[]): void {
  if (typeof window === 'undefined' || areas.length === 0) return;
  window.dispatchEvent(new CustomEvent<readonly AreaDosDados[]>(EVENTO, { detail: [...areas] }));
}

/** Chama `reler` quando chegar um aviso para `area`. */
export function useAoAlterarDados(area: AreaDosDados, reler: () => void): void {
  const atual = useRef(reler);
  useEffect(() => { atual.current = reler; }, [reler]);
  useEffect(() => {
    const ouvir = (evento: Event) => {
      const areas = (evento as CustomEvent<readonly AreaDosDados[]>).detail;
      if (Array.isArray(areas) && areas.includes(area)) atual.current();
    };
    window.addEventListener(EVENTO, ouvir);
    return () => window.removeEventListener(EVENTO, ouvir);
  }, [area]);
}
