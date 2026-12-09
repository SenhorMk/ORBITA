'use client';

import type { ReactNode } from 'react';

import { AbasDeVisao } from '@/components/ui/AbasDeVisao';
import type { ConfiguracaoDoAssistente, Permissao, TemaDePolitica, Tom } from '@/services/sac/assistente/configuracao/configuracao';
import type { ProvedorDeIa } from '@/services/sac/assistente/configuracao/modelos';
import type { ChaveSalva } from '@/services/sac/assistente/configuracao/servicoDaConfiguracao';

/** Peças compartilhadas pelas seções da aba Assistente. */
export type PresetId = Exclude<Tom['preset'], 'personalizado'>;
export interface Opcoes {
  readonly modelos: ReadonlyArray<{ id: string; provedor: ProvedorDeIa; nome: string; selo: string; resumo: string; custoPorMilMensagens: number }>;
  readonly provedores: Readonly<Record<ProvedorDeIa, { nome: string; ondeCriarChave: string }>>;
  readonly presets: Readonly<Record<PresetId, { nome: string; descricao: string; exemplo: string; valores: Omit<Tom, 'preset' | 'instrucoesExtras' | 'evitar'> }>>;
  readonly permissoes: Readonly<Record<Permissao, { nome: string; descricao: string; disponivel: boolean }>>;
  readonly temas: Readonly<Record<TemaDePolitica, { titulo: string; exemplos: readonly string[] }>>;
}
export interface Leitura { config: ConfiguracaoDoAssistente; versao: number; chave: ChaveSalva; pendencias: string[]; opcoes: Opcoes }

export const MOTIVOS: Readonly<Record<string, string>> = {
  sem_permissao: 'Só o dono ou um administrador da organização pode configurar o assistente.',
  conflito_de_versao: 'Outra pessoa salvou antes de você. Recarregue para ver a versão atual.',
  configuracao_invalida: 'Algum campo está fora do formato.',
  nao_pode_ativar: 'Ainda falta algo para ligar o assistente.',
  formato_de_chave_invalido: 'Essa chave não tem o formato do provedor escolhido.',
  chave_recusada: 'O provedor recusou a chave. Confira se copiou inteira e se ela está ativa.',
  provedor_indisponivel: 'Não deu para falar com o provedor agora. Tente de novo em instantes.',
  indisponivel: 'O serviço não respondeu. Tente de novo.',
};
export const SELOS: Readonly<Record<string, string>> = { recomendado: 'Recomendado', economico: 'Econômico', avancado: 'Mais capaz', gratis_limitado: 'Grátis com limite' };

export type RespostaDaApi = { success?: boolean; motivo?: string; detalhes?: string[]; [campo: string]: unknown };
export async function lerJson<T>(resposta: Response): Promise<RespostaDaApi & Partial<T>> {
  return resposta.json().catch(() => ({ success: false, motivo: 'indisponivel' }));
}

export function Cartao({ titulo, icone, children, acao }: { titulo: string; icone: ReactNode; children: ReactNode; acao?: ReactNode }) {
  return (
    <section className="flex flex-col min-w-0" style={{ gap: 12, padding: 16, borderRadius: 20, background: 'var(--glass2)', border: '1px solid var(--line)' }}>
      <header className="flex items-center justify-between flex-wrap" style={{ gap: 10 }}>
        <h2 className="flex items-center m-0" style={{ gap: 7, font: '600 13px/1.2 var(--font-archivo), sans-serif', color: 'var(--txt)' }}>{icone}{titulo}</h2>
        {acao}
      </header>
      {children}
    </section>
  );
}

export function Escolha<T extends string>({ rotulo, valor, opcoes, onMudar }: { rotulo: string; valor: T; opcoes: ReadonlyArray<{ id: T; rotulo: string }>; onMudar: (v: T) => void }) {
  return (
    <div className="flex flex-col" style={{ gap: 6 }}>
      <span className="orbita-eyebrow">{rotulo}</span>
      <AbasDeVisao rotulo={rotulo} abas={opcoes} ativa={valor} onMudar={onMudar} />
    </div>
  );
}

export function Ajuda({ children }: { children: ReactNode }) {
  return <p className="text-[11px] m-0" style={{ color: 'var(--txt3)' }}>{children}</p>;
}

