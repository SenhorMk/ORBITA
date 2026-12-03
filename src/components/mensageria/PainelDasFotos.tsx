'use client';

import { useCallback, useEffect, useState } from 'react';

import type { AuthenticatedFetch } from '@/components/organizacao/useOrganizationPanel';
import {
  RespostaDaExclusaoSchema,
  RespostaDasEvidenciasSchema,
  type Evidencia,
  type MotivoDaRejeicao,
} from '@/lib/integrations/contratoDasEvidencias';
import { Aviso } from './Aviso';

const CHIP = { height: 28, fontSize: 11 } as const;
const NOTA = { fontSize: 11, color: 'var(--txt3)' } as const;
const ERRO_DE_LEITURA = 'Não foi possível ler as fotos desta conversa.';

const REJEICAO: Record<MotivoDaRejeicao, string> = {
  tipo_nao_suportado: 'Tipo de arquivo não aceito.',
  grande_demais: 'Arquivo acima de 5 MB.',
  limite_por_mensagem: 'Mais de 3 fotos na mesma mensagem; esta não foi aceita.',
  formato_invalido: 'Não é uma imagem JPEG, PNG ou WebP válida.',
  dimensoes_invalidas: 'Imagem grande demais em pixels.',
  malicioso: 'Bloqueada pelo antivírus.',
  origem_recusada: 'Endereço do arquivo fora da instância Chatwoot da conexão.',
  url_expirada: 'O link do arquivo expirou antes da verificação. Peça a foto de novo.',
  indisponivel: 'Não foi possível verificar depois de várias tentativas. Peça a foto de novo.',
  conexao_indisponivel: 'A conexão com o Chatwoot foi removida.',
};

type Estado = { readonly evidencias: readonly Evidencia[] } | { readonly erro: string };

async function lerFotos(fetchWithAuth: AuthenticatedFetch, conversaId: string): Promise<Estado> {
  try {
    const resposta = await fetchWithAuth(`/api/sac/evidencias?conversaId=${conversaId}`);
    if (!resposta?.ok) return { erro: ERRO_DE_LEITURA };
    const lido = RespostaDasEvidenciasSchema.safeParse(await resposta.json().catch(() => null));
    return lido.success ? { evidencias: lido.data.evidencias } : { erro: ERRO_DE_LEITURA };
  } catch {
    return { erro: ERRO_DE_LEITURA };
  }
}

function Foto({ evidencia, aoExcluir }: { readonly evidencia: Evidencia; readonly aoExcluir: (id: string) => Promise<string | null> }) {
  const [confirmando, setConfirmando] = useState(false);
  const [falha, setFalha] = useState<string | null>(null);
  const rotulo = `Foto ${evidencia.posicao}`;

  async function excluir() {
    setFalha(await aoExcluir(evidencia.id));
    setConfirmando(false);
  }

  return (
    <li className="flex flex-col" style={{ gap: 4, width: 104 }}>
      {evidencia.status === 'limpa' && evidencia.url !== null && (
        <a href={evidencia.url} target="_blank" rel="noopener noreferrer" aria-label={`Abrir ${rotulo}`}>
          {/* URL assinada de 60 s: o otimizador de imagem do Next não pode guardá-la. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={evidencia.url} alt={rotulo} width={96} height={96} referrerPolicy="no-referrer"
            style={{ width: 96, height: 96, objectFit: 'cover', borderRadius: 10, border: '1px solid var(--line)' }} />
        </a>
      )}
      {evidencia.status === 'limpa' && evidencia.url === null && <span style={NOTA}>{rotulo}: não abriu agora. Atualize.</span>}
      {(evidencia.status === 'pendente' || evidencia.status === 'processando') && <span style={NOTA}>{rotulo}: em verificação…</span>}
      {evidencia.status === 'rejeitada' && (
        <output style={{ fontSize: 11, color: 'var(--warning)' }}>{rotulo}: {evidencia.motivo ? REJEICAO[evidencia.motivo] : 'Recusada.'}</output>
      )}
      {confirmando ? (
        <div className="flex" style={{ gap: 4 }}>
          <button type="button" className="orbita-chip cursor-pointer" style={CHIP} onClick={() => void excluir()}>Confirmar</button>
          <button type="button" className="orbita-chip cursor-pointer" style={CHIP} onClick={() => setConfirmando(false)}>Cancelar</button>
        </div>
      ) : (
        <button type="button" className="orbita-chip cursor-pointer" style={CHIP} onClick={() => setConfirmando(true)} aria-label={`Excluir ${rotulo}`}>
          Excluir
        </button>
      )}
      {falha !== null && <span style={{ fontSize: 11, color: 'var(--danger)' }}>{falha}</span>}
    </li>
  );
}

/**
 * As fotos recebidas na conversa (MSG-016). Só a cópia limpa aparece; em
 * quarentena ou recusada, a tela diz por quê. Sem fotos, não ocupa espaço.
 */
export function PainelDasFotos({ fetchWithAuth, conversaId }: { readonly fetchWithAuth: AuthenticatedFetch; readonly conversaId: string | null }) {
  const [guardado, setGuardado] = useState<{ readonly conversa: string; readonly estado: Estado } | null>(null);
  const [geracao, setGeracao] = useState(0);

  useEffect(() => {
    if (conversaId === null) return undefined;
    let vivo = true;
    void lerFotos(fetchWithAuth, conversaId).then((estado) => {
      if (vivo) setGuardado({ conversa: conversaId, estado });
    });
    return () => {
      vivo = false;
    };
  }, [fetchWithAuth, conversaId, geracao]);

  const recarregar = useCallback(() => setGeracao((g) => g + 1), []);

  const excluir = useCallback(async (id: string): Promise<string | null> => {
    try {
      const resposta = await fetchWithAuth(`/api/sac/evidencias?evidenciaId=${id}`, { method: 'DELETE' });
      if (resposta?.status === 403) return 'Só quem administra a organização pode excluir.';
      if (!resposta?.ok || !RespostaDaExclusaoSchema.safeParse(await resposta.json().catch(() => null)).success) {
        return 'Não foi possível excluir.';
      }
      recarregar();
      return null;
    } catch {
      return 'Não foi possível excluir.';
    }
  }, [fetchWithAuth, recarregar]);

  if (conversaId === null) return null;
  const estado = guardado?.conversa === conversaId ? guardado.estado : null;
  if (estado === null) return <p style={{ ...NOTA, margin: 0 }} aria-live="polite">Lendo as fotos…</p>;

  return (
    <section aria-label="Fotos da conversa" className="flex flex-col" style={{ gap: 6 }}>
      <div className="flex items-center" style={{ gap: 8 }}>
        <span className="orbita-eyebrow flex-1" style={{ color: 'var(--txt3)' }}>Fotos</span>
        <button type="button" onClick={recarregar} className="orbita-chip cursor-pointer" style={CHIP} aria-label="Atualizar fotos">
          Atualizar
        </button>
      </div>
      {'erro' in estado ? (
        <Aviso tom="erro">{estado.erro}</Aviso>
      ) : estado.evidencias.length === 0 ? (
        <p style={{ ...NOTA, margin: 0 }}>Nenhuma foto recebida nesta conversa.</p>
      ) : (
        <ul className="flex flex-wrap m-0 p-0 list-none" style={{ gap: 10 }}>
          {estado.evidencias.map((e) => <Foto key={e.id} evidencia={e} aoExcluir={excluir} />)}
        </ul>
      )}
    </section>
  );
}
