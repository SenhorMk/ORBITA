// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Consignacoes } from './Consignacoes';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/fetchWithAuth', () => ({ fetchWithAuth: fetchMock }));
vi.mock('@/lib/supabaseClient', () => ({ supabase: { from: () => {
  const query = { select() { return this; }, is() { return this; }, eq() { return this; }, order: async () => ({ data: [], error: null }) };
  return query;
} } }));

const remessa = {
  id: '11111111-1111-4111-8111-111111111111', numero: 3, situacao: 'aberta',
  cliente: { id: 'c', nome: 'Empório Sagrado' }, observacao: null, prazoAcerto: '2026-12-01', criadoEm: '2026-11-01T10:00:00Z',
  itens: [{ id: 'i1', produtoId: 'p1', nome: 'Rapé de Canela', codigo: null, enviada: 6, devolvida: 0, vendida: 4, precoUnitario: 12, blingSaida: 'lancado' }],
  eventos: [],
  resumo: {
    pecasNaLoja: 2, valorEnviado: 72, valorNaLoja: 24, valorVendido: 48, recebido: 0, aReceber: 48, emAberto: 72,
    pendenciasNoBling: 0, indeterminadosNoBling: 0, ultimaConferencia: '2026-11-20', vencida: true,
  },
};

const resposta = (corpo: unknown) => ({ ok: true, json: async () => corpo });

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
    init?.method === 'POST'
      ? resposta({ success: true, data: { _tag: 'ok', id: remessa.id } })
      : resposta({ success: true, data: [remessa] }));
});

describe('Consignações', () => {
  it('mostra o que está na loja, o que falta receber e a remessa vencida', async () => {
    render(<Consignacoes organizacaoId="org" />);

    const linha = (await screen.findByRole('button', { name: 'Empório Sagrado' })).closest('tr')!;
    expect(within(linha).getByText('2 pç · R$ 24,00')).toBeInTheDocument();
    expect(within(linha).getByText('Vencida')).toBeInTheDocument();
    expect(screen.getAllByText('R$ 48,00').length).toBeGreaterThan(0);
  });

  it('registra pagamento já sugerindo o valor vendido a receber', async () => {
    const user = userEvent.setup();
    render(<Consignacoes organizacaoId="org" />);

    await user.click(await screen.findByRole('button', { name: 'Empório Sagrado' }));
    await user.click(await screen.findByRole('button', { name: 'Registrar pagamento' }));
    expect(screen.getByLabelText('Valor (R$)')).toHaveValue('48.00');
    await user.click(screen.getByRole('button', { name: /Confirmar/ }));

    const envio = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST')!;
    expect(envio[0]).toBe(`/api/consignacoes/${remessa.id}`);
    expect(JSON.parse((envio[1] as RequestInit).body as string)).toMatchObject({ operacao: 'pagamento', valor: 48, formaPagamento: 'PIX' });
    expect(await screen.findByText('Pagamento registrado no financeiro.')).toBeInTheDocument();
  });

  it('conferência "vendeu tudo" zera o que está na loja', async () => {
    const user = userEvent.setup();
    render(<Consignacoes organizacaoId="org" />);

    await user.click(await screen.findByRole('button', { name: 'Empório Sagrado' }));
    await user.click(await screen.findByRole('button', { name: 'Conferir o que está na loja' }));
    expect(screen.getByLabelText('Na loja: Rapé de Canela')).toHaveValue(2);
    await user.click(screen.getByRole('button', { name: /Vendeu tudo/ }));
    await user.click(screen.getByRole('button', { name: /Confirmar/ }));

    const envio = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST')!;
    expect(JSON.parse((envio[1] as RequestInit).body as string)).toMatchObject({ operacao: 'conferencia', itens: [{ itemId: 'i1', quantidade: 0 }] });
  });
});
