import { NextResponse } from 'next/server';
import { bling } from '@/services/bling';
import { resolveVerifiedOrganizationScope } from '@/lib/requestOrganizationContext';
import { registrarFalhaInterna, MENSAGEM_PUBLICA_DE_FALHA } from '@/lib/observability/falhaInterna';
import {
  apenasDigitos,
  type FornecedorCriado,
  type FornecedorRequestBody,
} from '@/lib/config/fornecedorContract';

export const dynamic = 'force-dynamic';

interface BlingContatoTipo {
  readonly id?: number | string;
}

interface BlingContato {
  readonly id?: number | string;
  readonly nome?: string;
  readonly tipo?: string | number;
  readonly tipos?: readonly (BlingContatoTipo | string | number)[];
}

export async function GET(request: Request) {
  try {
    // O escopo de organização resolve identidade e vínculo, e distingue 401
    // (sem sessão), 403 (sem vínculo) e 503 (indisponível).

    const scopeResult = await resolveVerifiedOrganizationScope(request);
    if (scopeResult._tag !== 'RequestScopeResolved') return scopeResult.response;
    const blingClient = bling.forVerifiedOrganization(scopeResult.scope);

    // Buscamos os primeiros 200 contatos
    const contatos: BlingContato[] = await blingClient.getClientes(1, 200);

    // Filtramos fornecedores (tipo F no Bling) ou retornamos todos
    const fornecedores = contatos.filter((c: BlingContato) => {
      const tipos = c.tipos || c.tipo;
      if (!tipos) return true;
      if (Array.isArray(tipos)) {
        return tipos.some((t) => {
          if (typeof t === 'object' && t !== null && 'id' in t) {
            return t.id === 2 || t.id === '2';
          }
          return t === 2 || t === 'F' || t === '2';
        });
      }
      return tipos === 'F' || tipos === 2 || tipos === '2';
    });

    return NextResponse.json({ success: true, data: fornecedores });
  } catch (error: unknown) {
    // A mensagem do erro fica só no log (CWE-209); o cliente recebe frase fixa.
    registrarFalhaInterna('financeiro.fornecedores.listar', error);
    return NextResponse.json({ success: false, error: MENSAGEM_PUBLICA_DE_FALHA }, { status: 500 });
  }
}

// POST: Cria um novo fornecedor real no Bling com dados da BrasilAPI
export async function POST(request: Request) {
  try {
    // O escopo de organização resolve identidade e vínculo, e distingue 401
    // (sem sessão), 403 (sem vínculo) e 503 (indisponível).

    const scopeResult = await resolveVerifiedOrganizationScope(request);
    if (scopeResult._tag !== 'RequestScopeResolved') return scopeResult.response;
    const blingClient = bling.forVerifiedOrganization(scopeResult.scope);

    const body = (await request.json()) as FornecedorRequestBody;
    const { logradouro, numero, bairro, municipio, uf, cep, telefone, email } = body;
    const cnpj = apenasDigitos(body.cnpj);
    const nome = body.nome?.trim() ?? '';

    if (!cnpj || !nome) {
      return NextResponse.json({ success: false, error: 'CNPJ e nome são obrigatórios.' }, { status: 400 });
    }

    const fornecedorCriado = await blingClient.createContato({
      nome,
      cnpj,
      tipo: 'J',
      indicadorIe: 1,
      endereco: logradouro,
      numero: numero || 'S/N',
      bairro: bairro || undefined,
      cidade: municipio || undefined,
      uf: uf || undefined,
      cep: cep ? apenasDigitos(cep) : undefined,
      telefone: telefone || undefined,
      email: email || undefined,
    });

    // O Bling devolve só `{ data: { id } }`. O cliente precisa do fornecedor
    // pronto para selecionar na despesa, então devolvemos o que gravamos.
    const id = Number((fornecedorCriado as { data?: { id?: number | string } } | null)?.data?.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      registrarFalhaInterna('financeiro.fornecedores.criar', new Error('Bling não devolveu o ID do contato criado.'));
      return NextResponse.json({ success: false, error: MENSAGEM_PUBLICA_DE_FALHA }, { status: 502 });
    }
    const data: FornecedorCriado = {
      id,
      nome,
      fantasia: body.nome_fantasia || undefined,
      numeroDocumento: cnpj,
    };
    return NextResponse.json({ success: true, data });
  } catch (error: unknown) {
    // O POST tem o próprio `catch`, com a mesma política: frase pública fixa,
    // sem a mensagem do erro (CWE-209).
    registrarFalhaInterna('financeiro.fornecedores.criar', error);
    return NextResponse.json({ success: false, error: MENSAGEM_PUBLICA_DE_FALHA }, { status: 500 });
  }
}
