import { NextResponse } from 'next/server';

import { MENSAGEM_PUBLICA_DE_FALHA, registrarFalhaInterna } from '@/lib/observability/falhaInterna';
import { resolveActiveRequestOrganizationContext } from '@/lib/requestOrganizationContext';
import { supabaseServer } from '@/lib/supabaseServer';
import { excluirEvidencia, lerEvidenciasDaConversa } from '@/services/sac/evidenciasDaConversa';

import { criarRotasDasEvidencias } from './handlers';

export const dynamic = 'force-dynamic';

const rotas = criarRotasDasEvidencias({
  resolverContexto: resolveActiveRequestOrganizationContext,
  ler: (scope, conversaId) => lerEvidenciasDaConversa(supabaseServer, scope, conversaId),
  excluir: (scope, evidenciaId) => excluirEvidencia(supabaseServer, scope, evidenciaId),
});

function comFalhaSegura(operacao: string, rota: keyof typeof rotas) {
  return async function tratar(request: Request) {
    try {
      return await rotas[rota](request);
    } catch (erro: unknown) {
      registrarFalhaInterna(operacao, erro);
      return NextResponse.json({ success: false, error: MENSAGEM_PUBLICA_DE_FALHA }, { status: 500 });
    }
  };
}

/** Fotos recebidas na conversa (MSG-016): estado, motivo e a URL curta da cópia limpa. */
export const GET = comFalhaSegura('sac.evidencias.listar', 'listar');

/** Excluir uma foto: some da tela e a cópia entra na fila de remoção do Storage. */
export const DELETE = comFalhaSegura('sac.evidencias.excluir', 'excluir');
