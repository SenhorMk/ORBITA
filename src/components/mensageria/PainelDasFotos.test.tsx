/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { PainelDasFotos } from './PainelDasFotos';

const CONVERSA = 'c0000000-0000-4000-8000-000000000001';
const OUTRA = 'c0000000-0000-4000-8000-000000000002';
const evidencia = (campos: Record<string, unknown>) => ({
  id: 'e0000000-0000-4000-8000-000000000001', mensagemId: 'a0000000-0000-4000-8000-000000000001', casoId: null, posicao: 1,
  status: 'limpa', motivo: null, largura: 640, altura: 480, recebidaEm: '2026-11-16T10:00:00Z', url: 'https://storage.test/assinada', ...campos,
});
const json = (corpo: unknown, status = 200) => ({ ok: status < 300, status, json: async () => corpo }) as Response;
const lista = (...evidencias: unknown[]) => json({ success: true, versao: 1, evidencias });

describe('PainelDasFotos', () => {
  it('foto limpa aparece pela URL assinada, sem enviar referrer; em verificação e recusada dizem o porquê', async () => {
    const fetchWithAuth = vi.fn(async () => lista(
      evidencia({}),
      evidencia({ id: 'e0000000-0000-4000-8000-000000000002', posicao: 2, status: 'pendente', url: null, largura: null, altura: null }),
      evidencia({ id: 'e0000000-0000-4000-8000-000000000003', posicao: 3, status: 'rejeitada', motivo: 'malicioso', url: null }),
    ));
    render(<PainelDasFotos fetchWithAuth={fetchWithAuth} conversaId={CONVERSA} />);
    const foto = await screen.findByAltText('Foto 1');
    expect(foto).toHaveAttribute('src', 'https://storage.test/assinada');
    expect(foto).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(screen.getByText(/Foto 2: em verificação/u)).toBeInTheDocument();
    expect(screen.getByText(/Bloqueada pelo antivírus/u)).toBeInTheDocument();
    expect(fetchWithAuth).toHaveBeenCalledWith(`/api/sac/evidencias?conversaId=${CONVERSA}`);
  });

  it('sem fotos diz isso, em vez de aba vazia; resposta fora do contrato mostra erro e nenhuma imagem', async () => {
    const { rerender } = render(<PainelDasFotos fetchWithAuth={vi.fn(async () => lista())} conversaId={CONVERSA} />);
    expect(await screen.findByText('Nenhuma foto recebida nesta conversa.')).toBeInTheDocument();
    rerender(<PainelDasFotos fetchWithAuth={vi.fn(async () => lista(evidencia({ status: 'quem sabe' })))} conversaId={OUTRA} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Não foi possível ler as fotos/u);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('excluir pede confirmação; sem permissão, diz quem pode; com permissão, relê a lista', async () => {
    const fetchWithAuth = vi.fn(async (url: string, opcoes?: RequestInit) => {
      if (opcoes?.method === 'DELETE') return fetchWithAuth.mock.calls.filter(([, o]) => o?.method === 'DELETE').length === 1
        ? json({ success: false }, 403)
        : json({ success: true, versao: 1, resultado: 'excluida' });
      return lista(evidencia({}));
    });
    render(<PainelDasFotos fetchWithAuth={fetchWithAuth} conversaId={CONVERSA} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Excluir Foto 1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
    expect(await screen.findByText(/Só quem administra/u)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Foto 1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
    await waitFor(() => expect(fetchWithAuth.mock.calls.filter(([, o]) => !o?.method).length).toBe(2));
    expect(fetchWithAuth).toHaveBeenCalledWith(`/api/sac/evidencias?evidenciaId=${evidencia({}).id}`, { method: 'DELETE' });
  });
});
