/**
 * Contrato único de `POST /api/financeiro/fornecedores` (cadastro de
 * fornecedor a partir do CNPJ consultado na BrasilAPI).
 *
 * O cliente e o servidor tinham cada um os seus nomes de campo: o modal
 * mandava `cpf_cnpj`, `endereco` e `cidade`, e a rota lia `cnpj`,
 * `logradouro` e `municipio`. O CNPJ chegava sempre vazio e o cadastro era
 * recusado com "CNPJ e nome são obrigatórios" mesmo com tudo preenchido na
 * tela. Os dois lados agora montam e leem o corpo por aqui.
 */

export interface FornecedorRequestBody {
  readonly cnpj?: string;
  readonly nome?: string;
  readonly nome_fantasia?: string;
  readonly logradouro?: string;
  readonly numero?: string;
  readonly bairro?: string;
  readonly municipio?: string;
  readonly uf?: string;
  readonly cep?: string;
  readonly telefone?: string;
  readonly email?: string;
}

/** Fornecedor recém-criado, no formato que o seletor da despesa usa. */
export interface FornecedorCriado {
  readonly id: number;
  readonly nome: string;
  readonly fantasia?: string;
  readonly numeroDocumento?: string;
}

/** O que a BrasilAPI devolve e o modal guarda. */
export interface DadosDoCNPJ {
  readonly razao_social: string;
  readonly nome_fantasia: string;
  readonly logradouro: string;
  readonly numero: string;
  readonly bairro: string;
  readonly municipio: string;
  readonly uf: string;
  readonly cep: string;
  readonly ddd_telefone_1?: string;
  readonly email?: string;
}

const vazioParaUndefined = (valor: string | undefined | null): string | undefined => {
  const limpo = valor?.trim();
  return limpo ? limpo : undefined;
};

export function apenasDigitos(valor: string | undefined | null): string {
  return (valor ?? '').replace(/\D/g, '');
}

/** Monta o corpo do POST a partir do CNPJ digitado e dos dados da Receita. */
export function montarFornecedorRequest(
  cnpjDigitado: string,
  dados: DadosDoCNPJ | null,
  nomeManual = '',
): FornecedorRequestBody {
  return {
    cnpj: vazioParaUndefined(apenasDigitos(cnpjDigitado)),
    nome: vazioParaUndefined(dados ? (dados.nome_fantasia || dados.razao_social) : nomeManual),
    nome_fantasia: vazioParaUndefined(dados?.nome_fantasia),
    logradouro: vazioParaUndefined(dados?.logradouro),
    numero: vazioParaUndefined(dados?.numero),
    bairro: vazioParaUndefined(dados?.bairro),
    municipio: vazioParaUndefined(dados?.municipio),
    uf: vazioParaUndefined(dados?.uf),
    cep: vazioParaUndefined(apenasDigitos(dados?.cep)),
    telefone: vazioParaUndefined(dados?.ddd_telefone_1),
    email: vazioParaUndefined(dados?.email),
  };
}
