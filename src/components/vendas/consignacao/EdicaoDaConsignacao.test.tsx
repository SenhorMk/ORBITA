// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DrawerDaRemessa } from './DrawerDaRemessa';
import { resumirRemessa, type Remessa } from '@/lib/consignacao/resumoDaRemessa';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/fetchWithAuth', () => ({ fetchWithAuth: fetchMock }));
vi.mock('@/components/ManualOrderModal', () => ({ loadManualOrderFormData: async (clientes: (v: unknown[]) => void, produtos: (v: unknown[]) => void) => {
  clientes([{ id: 'c', nome: 'Mística', bling_id: '10' }]);
  produtos([{ id: 'p', nome: 'Produto: A', estoque: 20, preco: 12, bling_id: '901' }]);
  return [];
} }));
vi.mock('@/components/ClienteEditModal', () => ({ ClienteEditModal: () => null }));
const remessa: Remessa = {
  id: 'r', numero: 1, revisao: 3, situacao: 'aberta', cliente: { id: 'c', nome: 'Mística' },
  observacao: 'Combinado', prazoAcerto: '2026-12-30', criadoEm: '2026-12-10T10:00:00Z',
  itens: [{ id: 'i', produtoId: 'p', nome: 'Produto: A', codigo: null, enviada: 6, devolvida: 0, vendida: 0, precoUnitario: 12, blingSaida: 'falhou' }],
  eventos: [],
};
const props = (r = remessa) => ({ remessa: { ...r, resumo: resumirRemessa(r, '2026-12-10') }, onFechar: vi.fn(), onAlterada: vi.fn(async () => {}) });
beforeEach(() => fetchMock.mockReset());

describe('editar consignação pelo detalhe', () => {
  it('abre os dados existentes e salva quantidade, preço, revisão e observação', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { id: 'r' } }) });
    render(<DrawerDaRemessa {...props()} />);
    await user.click(screen.getByRole('button', { name: 'Editar consignação' }));
    const modal = screen.getByRole('dialog', { name: 'Editar consignação' });
    const quantidade = within(modal).getByLabelText('Quantidade de Produto: A');
    expect(quantidade).toHaveValue(6);
    expect(within(modal).getByLabelText('Preço de atacado de Produto: A')).toHaveValue(12);
    await user.clear(quantidade);
    await user.type(quantidade, '4');
    await user.clear(within(modal).getByLabelText('Observação'));
    await user.type(within(modal).getByLabelText('Observação'), 'Corrigido');
    await user.click(within(modal).getByRole('button', { name: 'Salvar alterações' }));
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toMatchObject({ operacao: 'editar', revisao: 3, observacao: 'Corrigido',
      itens: [{ produtoId: 'p', quantidade: 4, precoUnitario: 12 }] });
    expect(await screen.findByText('Consignação atualizada.')).toBeInTheDocument();
  });

  it('bloqueia após pagamento parcial mesmo se o resumo recebido estiver desatualizado', () => {
    const r: Remessa = { ...remessa, eventos: [{ id: 'e', tipo: 'pagamento', data: '2026-12-10', valor: 1,
      formaPagamento: 'PIX', observacao: null, itens: [], criadoEm: '2026-12-10T11:00:00Z' }] };
    const p = props(r);
    render(<DrawerDaRemessa {...p} remessa={{ ...p.remessa, resumo: { ...p.remessa.resumo, recebido: 0 } }} />);
    expect(screen.getByRole('button', { name: 'Editar consignação' })).toBeDisabled();
    expect(screen.getByText(/Edição bloqueada/)).toBeInTheDocument();
  });

  it('preserva o formulário se o pagamento entrou durante a edição', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ success: false, error: 'A consignação já recebeu pagamento.' }) });
    render(<DrawerDaRemessa {...props()} />);
    await user.click(screen.getByRole('button', { name: 'Editar consignação' }));
    const modal = screen.getByRole('dialog', { name: 'Editar consignação' });
    await user.click(within(modal).getByRole('button', { name: 'Salvar alterações' }));
    expect(await within(modal).findByText('A consignação já recebeu pagamento.')).toBeInTheDocument();
    expect(within(modal).getByLabelText('Observação')).toHaveValue('Combinado');
  });

  it('confere cem itens ativos sem enviar itens removidos do histórico', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { id: 'r' } }) });
    const r: Remessa = { ...remessa, itens: [
      ...Array.from({ length: 100 }, (_, n) => ({ ...remessa.itens[0], id: `i${n}`, produtoId: `p${n}` })),
      { ...remessa.itens[0], id: 'removido', produtoId: 'removido', enviada: 0 },
    ] };
    render(<DrawerDaRemessa {...props(r)} />);
    await user.click(screen.getByRole('button', { name: 'Conferir o que está na loja' }));
    await user.click(screen.getByRole('button', { name: /Vendeu tudo/ }));
    await user.click(screen.getByRole('button', { name: /Confirmar/ }));
    const pedido = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(pedido.itens).toHaveLength(100);
    expect(pedido.itens.some((i: {itemId: string}) => i.itemId === 'removido')).toBe(false);
  });

  it('trata um resumo malformado como resposta não confirmada', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { bling: {
      lancados: 0, falhas: 1, indeterminados: 0, semDeposito: false, motivos: { segredo: 'não renderizar' },
    } } }) });
    render(<DrawerDaRemessa {...props()} />);
    await user.click(screen.getByRole('button', { name: 'Reenviar pendentes e recusados' }));
    expect(await screen.findByText(/A resposta não pôde ser confirmada/)).toBeInTheDocument();
    expect(screen.queryByText('não renderizar')).not.toBeInTheDocument();
  });
});
