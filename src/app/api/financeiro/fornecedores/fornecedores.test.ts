/**
 * Cadastro de fornecedor pelo CNPJ: o corpo que o modal monta tem de ser o
 * corpo que a rota lê.
 *
 * O defeito: o modal mandava `cpf_cnpj` e a rota lia `cnpj`. Com o CNPJ
 * digitado e os campos já preenchidos pela Receita, salvar respondia
 * "CNPJ e nome são obrigatórios". Estes casos passam o corpo montado por
 * `montarFornecedorRequest` direto para o `POST`, sem reescrever à mão.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FronteiraDeAutorizacao, requisicao, OWNER_ID } from '../../__testkit__/fronteiraDeAutorizacao';
import { montarFornecedorRequest, type DadosDoCNPJ } from '@/lib/config/fornecedorContract';

let fronteira = new FronteiraDeAutorizacao();
const createContatoMock = vi.fn();

vi.mock('@/lib/supabaseServer', () => ({
  get supabaseServer() {
    return fronteira.supabaseServer;
  },
}));
vi.mock('@/services/bling', () => ({
  bling: {
    forVerifiedOrganization: () => ({ createContato: createContatoMock, getClientes: vi.fn() }),
  },
}));

const DADOS_DA_RECEITA: DadosDoCNPJ = {
  razao_social: 'ACME COMERCIO LTDA',
  nome_fantasia: 'ACME',
  logradouro: 'RUA DAS FLORES',
  numero: '123',
  bairro: 'CENTRO',
  municipio: 'SAO PAULO',
  uf: 'SP',
  cep: '01001-000',
  ddd_telefone_1: '1133334444',
  email: 'contato@acme.test',
};

const URL_DA_ROTA = 'https://orbita.test/api/financeiro/fornecedores';

describe('POST /api/financeiro/fornecedores com o corpo do modal', () => {
  beforeEach(() => {
    createContatoMock.mockReset();
    createContatoMock.mockResolvedValue({ data: { id: 987654 } });
    fronteira = new FronteiraDeAutorizacao();
    fronteira.sessaoDe(OWNER_ID).vinculoDe('owner');
  });

  it('salva com CNPJ mascarado e dados da Receita, sem recusar por campo obrigatório', async () => {
    const { POST } = await import('./route');
    const corpo = montarFornecedorRequest('12.345.678/0001-90', DADOS_DA_RECEITA);

    const resposta = await POST(requisicao(URL_DA_ROTA, { metodo: 'POST', corpo }));

    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toEqual({
      success: true,
      data: { id: 987654, nome: 'ACME', fantasia: 'ACME', numeroDocumento: '12345678000190' },
    });
    expect(createContatoMock).toHaveBeenCalledWith(expect.objectContaining({
      nome: 'ACME',
      cnpj: '12345678000190',
      endereco: 'RUA DAS FLORES',
      numero: '123',
      bairro: 'CENTRO',
      cidade: 'SAO PAULO',
      uf: 'SP',
      cep: '01001000',
      telefone: '1133334444',
      email: 'contato@acme.test',
    }));
  });

  it('usa a razão social quando a empresa não tem nome fantasia', async () => {
    const { POST } = await import('./route');
    const corpo = montarFornecedorRequest('12345678000190', { ...DADOS_DA_RECEITA, nome_fantasia: '' });

    const resposta = await POST(requisicao(URL_DA_ROTA, { metodo: 'POST', corpo }));

    expect(resposta.status).toBe(200);
    expect(createContatoMock).toHaveBeenCalledWith(expect.objectContaining({ nome: 'ACME COMERCIO LTDA' }));
  });

  it('continua recusando sem CNPJ, e nada vai ao Bling', async () => {
    const { POST } = await import('./route');
    const corpo = montarFornecedorRequest('', DADOS_DA_RECEITA);

    const resposta = await POST(requisicao(URL_DA_ROTA, { metodo: 'POST', corpo }));

    expect(resposta.status).toBe(400);
    expect(createContatoMock).not.toHaveBeenCalled();
  });

  it('não devolve fornecedor sem ID quando o Bling não confirma o ID', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    createContatoMock.mockResolvedValue({});
    const { POST } = await import('./route');
    const corpo = montarFornecedorRequest('12345678000190', DADOS_DA_RECEITA);

    const resposta = await POST(requisicao(URL_DA_ROTA, { metodo: 'POST', corpo }));

    expect(resposta.status).toBe(502);
    expect(((await resposta.json()) as { success: boolean }).success).toBe(false);
  });
});
