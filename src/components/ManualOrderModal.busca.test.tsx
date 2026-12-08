// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ManualOrderModal } from './ManualOrderModal';

const dados = vi.hoisted(() => ({
  clientes: [
    { id: 'c1', nome: 'Loja Natureza Viva', bling_id: '10', cpf_cnpj: '12.345.678/0001-90', telefone: '(11) 98888-7777' },
    { id: 'c2', nome: 'Empório Sagrado', bling_id: '11', cpf_cnpj: null, telefone: null },
  ],
  produtos: [
    { id: 'p1', nome: 'Etiqueta Kumbaya Portal de Luz', codigo: 'ETQ-KUM-LUZ', preco: 5, estoque: 17, estoque_reservado: 0, bling_id: '1' },
    { id: 'p2', nome: 'Etiqueta Kumbaya Portal da Harmonia', codigo: 'ETQ-KUM-HAR', preco: 5, estoque: 2, estoque_reservado: 2, bling_id: '2' },
  ],
}));

vi.mock('@/lib/fetchWithAuth', () => ({ fetchWithAuth: vi.fn() }));
vi.mock('@/lib/supabaseClient', () => ({ supabase: {
  auth: { getSession: vi.fn() },
  from: (tabela: string) => {
    const query = {
      select() { return this; }, is() { return this; }, eq() { return this; },
      order: async () => ({ data: tabela === 'clientes' ? dados.clientes : dados.produtos, error: null }),
    };
    return query;
  },
} }));

const ORG = '11111111-1111-4111-8111-111111111111';

describe('novo pedido: busca de cliente e produto', () => {
  it('acha o cliente pelo telefone e permite trocar', async () => {
    localStorage.clear();
    const user = userEvent.setup();
    render(<ManualOrderModal open onOpenChange={vi.fn()} organizacaoId={ORG} />);

    await user.type(screen.getByRole('combobox', { name: 'Cliente' }), '98888');
    const opcoes = within(await screen.findByLabelText('Cliente', { selector: 'div' })).getAllByRole('button');
    expect(opcoes).toHaveLength(1);
    await user.keyboard('{Enter}');

    expect(screen.getByText('Loja Natureza Viva')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Trocar cliente' }));
    expect(screen.getByRole('combobox', { name: 'Cliente' })).toBeInTheDocument();
  });

  it('acha produto por parte do nome, mostra sem estoque bloqueado e adiciona pelo teclado', async () => {
    localStorage.clear();
    const user = userEvent.setup();
    render(<ManualOrderModal open onOpenChange={vi.fn()} organizacaoId={ORG} />);

    await user.type(screen.getByRole('combobox', { name: 'Buscar Produto' }), 'kumbaya');
    const lista = await screen.findByLabelText('Buscar Produto', { selector: 'div' });
    const semEstoque = within(lista).getByRole('button', { name: /Harmonia/ });
    expect(semEstoque).toBeDisabled();
    expect(semEstoque).toHaveTextContent('sem estoque');

    await user.keyboard('{Enter}');
    expect(screen.getByRole('spinbutton', { name: 'Quantidade de Etiqueta Kumbaya Portal de Luz' })).toHaveValue(1);
  });

  it('Esc com a lista aberta fecha só a lista, não o pedido', async () => {
    localStorage.clear();
    const user = userEvent.setup(), onOpenChange = vi.fn();
    render(<ManualOrderModal open onOpenChange={onOpenChange} organizacaoId={ORG} />);

    const campo = screen.getByRole('combobox', { name: 'Buscar Produto' });
    await user.type(campo, 'kumbaya');
    expect(campo).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');

    expect(campo).toHaveAttribute('aria-expanded', 'false');
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('o botão Novo contato abre o cadastro sem fechar o pedido', async () => {
    localStorage.clear();
    const user = userEvent.setup();
    render(<ManualOrderModal open onOpenChange={vi.fn()} organizacaoId={ORG} />);

    await user.click(screen.getByRole('button', { name: /Novo contato/ }));
    expect(await screen.findByRole('dialog', { name: /contato/i })).toBeInTheDocument();
    // O pedido continua montado por baixo (o Radix só o esconde do leitor de tela enquanto o cadastro está por cima).
    expect(screen.getByText('Novo pedido manual')).toBeInTheDocument();
  });
});
