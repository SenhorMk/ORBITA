'use client';

import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';

import { fetchWithAuth } from '@/lib/fetchWithAuth';
import type { Remessa, ResumoDaRemessa } from '@/lib/consignacao/resumoDaRemessa';

export type RemessaComResumo = Remessa & { readonly resumo: ResumoDaRemessa };

export interface ResumoDoBlingNaTela {
  readonly lancados: number;
  readonly indeterminados: number;
  readonly falhas: number;
  readonly semDeposito: boolean;
  readonly motivos?: readonly string[];
}

export type RespostaDaConsignacao =
  | { readonly ok: true; readonly id?: string; readonly numero?: number; readonly bling?: ResumoDoBlingNaTela }
  | { readonly ok: false; readonly erro: string; readonly id?: string; readonly integracaoBloqueada?: boolean; readonly dadosSalvos?: boolean };

export const brl = (valor: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(valor);

/** "02/12" a partir de AAAA-MM-DD, sem fuso (a data já é civil). */
export function diaCurto(data: string | null): string {
  if (!data) return '—';
  const [ano, mes, dia] = data.slice(0, 10).split('-');
  return `${dia}/${mes}/${ano.slice(2)}`;
}

/** Frase sobre o que aconteceu no Bling, ou null quando tudo foi lançado. */
export function avisoDoBling(bling: ResumoDoBlingNaTela | undefined): string | null {
  if (!bling) return null;
  if (bling.semDeposito) {
    return 'Erro na integração: o depósito não foi confirmado. A consignação não foi concluída.';
  }
  const partes: string[] = [];
  if (bling.indeterminados > 0) partes.push('A integração não confirmou os lançamentos. A consignação está bloqueada.');
  if (bling.falhas > 0) partes.push('O Bling recusou a movimentação. A consignação não foi concluída.');
  if (bling.motivos?.length) partes.push(...bling.motivos);
  return partes.length ? `Bling: ${partes.join('; ')}.` : null;
}

export async function enviarConsignacao(caminho: string, corpo: unknown): Promise<RespostaDaConsignacao> {
  try {
    const resposta = await fetchWithAuth(caminho, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    });
    const json = respostaDoEnvio.safeParse(await resposta.json().catch(() => null));
    if (!json.success) return { ok: false, erro: 'A resposta não pôde ser confirmada. Atualize a lista antes de tentar de novo.' };
    if (!resposta.ok || !json.data.success) {
      return { ok: false, erro: json.data.error ?? 'Não foi possível concluir. Atualize a lista antes de tentar de novo.',
        id: json.data.data?.id, integracaoBloqueada: json.data.data?.integracaoBloqueada, dadosSalvos: json.data.data?.dadosSalvos };
    }
    const dados = json.data.data ?? {};
    return {
      ok: true,
      id: typeof dados.id === 'string' ? dados.id : undefined,
      numero: typeof dados.numero === 'number' ? dados.numero : undefined,
      bling: dados.bling,
    };
  } catch {
    return { ok: false, erro: 'A resposta não chegou. Recarregue a lista e confira antes de tentar de novo.' };
  }
}

const respostaDoEnvio = z.object({
  success: z.boolean(), error: z.string().optional(),
  data: z.object({
    id: z.string().optional(), numero: z.number().int().positive().optional(),
    integracaoBloqueada: z.boolean().optional(), dadosSalvos: z.boolean().optional(),
    bling: z.object({ lancados: z.number().int().nonnegative(), indeterminados: z.number().int().nonnegative(),
      falhas: z.number().int().nonnegative(), semDeposito: z.boolean(), motivos: z.array(z.string().max(250)).max(100).optional() }).optional(),
  }).optional(),
});

type Leitura = { readonly ok: true; readonly remessas: RemessaComResumo[] } | { readonly ok: false; readonly erro: string };

async function lerConsignacoes(): Promise<Leitura> {
  try {
    const resposta = await fetchWithAuth('/api/consignacoes');
    const json = await resposta.json().catch(() => null) as { success?: boolean; data?: RemessaComResumo[]; error?: string } | null;
    if (!resposta.ok || !json?.success || !json.data) return { ok: false, erro: json?.error ?? 'Não foi possível carregar as consignações.' };
    return { ok: true, remessas: json.data };
  } catch {
    return { ok: false, erro: 'Não foi possível carregar as consignações.' };
  }
}

/** Lista de remessas da organização ativa, com recarga manual. */
export function useConsignacoes(organizacaoId: string | null) {
  const [remessas, setRemessas] = useState<RemessaComResumo[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);

  const aplicar = useCallback((leitura: Leitura) => {
    if (leitura.ok) { setRemessas(leitura.remessas); setErro(null); } else { setErro(leitura.erro); }
  }, []);

  const recarregar = useCallback(async () => {
    if (!organizacaoId) return;
    setCarregando(true);
    aplicar(await lerConsignacoes());
    setCarregando(false);
  }, [organizacaoId, aplicar]);

  useEffect(() => {
    if (!organizacaoId) return;
    let vivo = true;
    void lerConsignacoes().then(leitura => { if (vivo) aplicar(leitura); });
    return () => { vivo = false; };
  }, [organizacaoId, aplicar]);

  return { remessas, erro, carregando, recarregar };
}
