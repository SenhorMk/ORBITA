import { referenciaNaConversa } from './rankingDeProdutos';

type Produto = { id: string; nome: string; codigo: string | null; estoque: number | null; estoque_reservado: number | null };
type Intencao = { acao: 'consultar' | 'baixar_uma' | 'alterar' | 'esclarecer'; produto: string };

export async function responderConsultaDeEstoque(
  intencao: Intencao,
  pergunta: string,
  ler: (referencia: string) => Promise<Produto[]>,
) {
  if (intencao.acao === 'alterar' || intencao.acao === 'baixar_uma') {
    return { estado: 'escrita_indisponivel', mensagem: 'A baixa pelo assistente ainda está indisponível. Seu estoque não mudou.' } as const;
  }
  if (intencao.acao !== 'consultar' || intencao.produto.trim().length < 2 || !referenciaNaConversa(intencao.produto, pergunta)) {
    return { estado: 'esclarecer', mensagem: 'Informe o nome ou o SKU do produto que quer consultar.' } as const;
  }
  const produtos = await ler(intencao.produto);
  if (!produtos.length) return { estado: 'sem_produto', mensagem: 'Não encontrei um produto ativo parecido com "' + intencao.produto + '". Tente outra parte do nome ou o SKU.' } as const;
  if (produtos.length !== 1) {
    return { estado: 'ambiguo', mensagem: 'Encontrei ' + Math.min(produtos.length, 5) + ' produtos parecidos. O saldo de cada um:',
      candidatos: produtos.slice(0, 5).map(({ nome, codigo, estoque, estoque_reservado }) => ({
        nome, codigo, disponivel: estoque === null || estoque_reservado === null ? null : Math.max(0, estoque - estoque_reservado),
      })) } as const;
  }
  const [{ id, nome, codigo, estoque, estoque_reservado }] = produtos;
  if (estoque === null || estoque_reservado === null) {
    return { estado: 'saldo_desconhecido', mensagem: 'O produto foi encontrado, mas o saldo disponível ainda não pôde ser confirmado.' } as const;
  }
  const disponivel = Math.max(0, estoque - estoque_reservado);
  return { estado: 'ok', produto: { id, nome, codigo, fisico: estoque, reservado: estoque_reservado, disponivel },
    mensagem: 'Saldo disponível no ORBITA: ' + disponivel + (disponivel === 1 ? ' unidade.' : ' unidades.') } as const;
}
