/**
 * Busca de cliente e de produto no modal de novo pedido.
 *
 * Usa o mesmo ranking tolerante do Assistente ORBITA (`rankingDeProdutos`):
 * "kumbaya" acha "Etiqueta Kumbaya Portal de Luz", "rape canela" acha
 * "Rapé de Canela de Velho", erro pequeno de digitação passa. Por cima dele,
 * o que contém o texto digitado literalmente também entra, para que um
 * pedaço do meio de uma palavra ("umba") nunca deixe a lista vazia.
 *
 * É só para escolher: o servidor revalida cliente, produto, preço e estoque.
 */
import { normalizarTexto, ranquearProdutos } from '@/services/assistenteAdministrativo/rankingDeProdutos';

export interface ClienteBuscavel {
  readonly id: string;
  readonly nome: string;
  readonly cpf_cnpj?: string | null;
  readonly telefone?: string | null;
}

export interface ProdutoBuscavel {
  readonly id: string;
  readonly nome: string;
  readonly codigo?: string | null;
  readonly estoque?: number | null;
  readonly estoque_reservado?: number | null;
}

const LIMITE_CLIENTES = 8;
const LIMITE_PRODUTOS = 10;

function digitos(texto: string | null | undefined): string {
  return (texto ?? '').replace(/\D/gu, '');
}

/** Junta duas listas sem repetir, na ordem da primeira, até `limite`. */
function unir<T extends { readonly id: string }>(primeira: readonly T[], segunda: readonly T[], limite: number): T[] {
  const vistos = new Set<string>();
  const resultado: T[] = [];
  for (const item of [...primeira, ...segunda]) {
    if (vistos.has(item.id)) continue;
    vistos.add(item.id);
    resultado.push(item);
    if (resultado.length >= limite) break;
  }
  return resultado;
}

/** Saldo que dá para vender agora: estoque menos o que já está reservado. */
export function disponivelDoProduto(produto: ProdutoBuscavel): number {
  return Math.max(0, (produto.estoque ?? 0) - (produto.estoque_reservado ?? 0));
}

/**
 * Clientes parecidos com o que foi digitado. Só números (3 ou mais) buscam no
 * CPF/CNPJ e no telefone; texto busca no nome. Sem texto, os primeiros da lista.
 */
export function buscarClientes<T extends ClienteBuscavel>(termo: string, clientes: readonly T[], limite = LIMITE_CLIENTES): T[] {
  const texto = termo.trim();
  if (!texto) return clientes.slice(0, limite);

  const numeros = digitos(texto);
  const soNumeros = numeros.length >= 3 && texto.replace(/[\s.\-/()+]/gu, '') === numeros;
  if (soNumeros) {
    return clientes
      .filter((c) => digitos(c.cpf_cnpj).includes(numeros) || digitos(c.telefone).includes(numeros))
      .slice(0, limite);
  }

  const ranqueados = ranquearProdutos(
    texto,
    clientes.map((cliente) => ({ id: cliente.id, nome: cliente.nome, codigo: null, cliente })),
    limite,
  ).map((c) => c.produto.cliente);
  const procurado = normalizarTexto(texto);
  const contem = clientes.filter((c) => normalizarTexto(c.nome).includes(procurado));
  return unir(ranqueados, contem, limite);
}

/** Produtos parecidos com o nome ou SKU digitado (a partir de 2 letras). */
export function buscarProdutosDoPedido<T extends ProdutoBuscavel>(termo: string, produtos: readonly T[], limite = LIMITE_PRODUTOS): T[] {
  const texto = termo.trim();
  if (texto.length < 2) return [];

  const ranqueados = ranquearProdutos(
    texto,
    produtos.map((produto) => ({ id: produto.id, nome: produto.nome, codigo: produto.codigo ?? null, produto })),
    limite,
  ).map((c) => c.produto.produto);
  const procurado = normalizarTexto(texto);
  const contem = produtos.filter((p) =>
    normalizarTexto(p.nome).includes(procurado) || normalizarTexto(p.codigo ?? '').includes(procurado));
  return unir(ranqueados, contem, limite);
}
