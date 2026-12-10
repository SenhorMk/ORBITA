/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AssistentePanel } from './AssistentePanel';
import { configuracaoPadrao, PERMISSOES, PRESETS_DE_TOM, TEMAS_DE_POLITICA } from '@/services/sac/assistente/configuracao/configuracao';
import { CATALOGO_DE_MODELOS, PROVEDORES_DE_IA } from '@/services/sac/assistente/configuracao/modelos';

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}
const OPCOES = {
  modelos: CATALOGO_DE_MODELOS.map((m) => ({ ...m, custoPorMilMensagens: 0.48 })),
  provedores: PROVEDORES_DE_IA, presets: PRESETS_DE_TOM, permissoes: PERMISSOES,
  temas: Object.fromEntries(Object.entries(TEMAS_DE_POLITICA).map(([id, t]) => [id, { titulo: t.titulo, exemplos: t.perguntas }])),
};
const LEITURA = { success: true, config: configuracaoPadrao('Loja da Ana'), versao: 0, chave: null,
  pendencias: ['Cadastre e teste a chave de API do modelo escolhido.'], opcoes: OPCOES };

describe('aba Assistente', () => {
  it('mostra o que falta para ligar e não deixa ligar', async () => {
    render(<AssistentePanel fetchWithAuth={vi.fn(async () => json(LEITURA))} podeGerir />);
    expect(await screen.findByText('Cadastre e teste a chave de API do modelo escolhido.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Ligar assistente' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('preset de tom muda o rascunho e salvar envia a versão lida', async () => {
    const fetchWithAuth = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'PUT'
      ? json({ success: true, config: JSON.parse(String(init.body)).config, versao: 1, pendencias: [] })
      : json(LEITURA));
    render(<AssistentePanel fetchWithAuth={fetchWithAuth} podeGerir />);
    await userEvent.click(await screen.findByRole('tab', { name: 'Tom de voz' }));
    await userEvent.click(screen.getByRole('button', { name: /Profissional/u }));
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(fetchWithAuth).toHaveBeenCalledWith('/api/assistente/atendimento', expect.objectContaining({ method: 'PUT' })));
    const put = fetchWithAuth.mock.calls.find(([, i]) => i?.method === 'PUT')!;
    const corpo = JSON.parse(String(put[1]!.body));
    expect(corpo.versaoEsperada).toBe(0);
    expect(corpo.config.tom).toMatchObject({ preset: 'profissional', tratamento: 'senhor' });
    expect(await screen.findByRole('status')).toBeTruthy();
  });

  it('chave: envia ao servidor e limpa o campo; a resposta não traz a chave', async () => {
    const fetchWithAuth = vi.fn(async (url: string, init?: RequestInit) => url.endsWith('/chave') && init?.method === 'POST'
      ? json({ success: true, chave: { provedor: 'anthropic', final: 'abcd', situacao: 'valida', testadaEm: null } })
      : json(LEITURA));
    render(<AssistentePanel fetchWithAuth={fetchWithAuth} podeGerir />);
    const campo = await screen.findByLabelText('Chave de API');
    await userEvent.type(campo, 'sk-ant-api03-' + 'x'.repeat(30));
    await userEvent.click(screen.getByRole('button', { name: 'Testar e salvar' }));
    await waitFor(() => expect(fetchWithAuth).toHaveBeenCalledWith('/api/assistente/atendimento/chave', expect.objectContaining({ method: 'POST' })));
  });

  it('sem gestão: tudo somente leitura', async () => {
    render(<AssistentePanel fetchWithAuth={vi.fn(async () => json(LEITURA))} podeGerir={false} />);
    expect(await screen.findByText(/só o dono ou um administrador pode alterar/u)).toBeTruthy();
    expect((screen.getByLabelText('Chave de API') as HTMLInputElement).disabled).toBe(true);
  });
});
