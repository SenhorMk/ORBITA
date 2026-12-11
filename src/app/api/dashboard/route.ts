import { NextResponse } from 'next/server';
import { estatisticasDosPedidos, pedidoRepository } from '@/repositories/pedidoRepository';
import { produtoRepository } from '@/repositories/produtoRepository';
import { clienteRepository } from '@/repositories/clienteRepository';
import { supabaseServer } from '@/lib/supabaseServer';
import { resolveVerifiedOrganizationScope } from '@/lib/requestOrganizationContext';
import { armazenamentoDeImagem } from '@/services/armazenamentoDeImagemEscolhido';
import { comImagemEfetiva } from '@/services/imagemEfetivaDoProduto';
import { CACHE_DO_PAINEL, casaComIfNoneMatch, etagDoPainel, lerVersaoDoPainel } from './versaoDoPainel';

export const dynamic = 'force-dynamic';

async function lerCategorias(organizacaoId: string) {
  const { data, error } = await supabaseServer.from('categorias').select('*').eq('organizacao_id', organizacaoId);
  if (error) throw error;
  return data ?? [];
}

export async function GET(request: Request) {
  try {
    const scopeResult = await resolveVerifiedOrganizationScope(request);
    if (scopeResult._tag !== 'RequestScopeResolved') return scopeResult.response;
    const scope = scopeResult.scope;

    // Versão lida ANTES dos dados: uma escrita no meio faz a próxima releitura
    // ver outra versão e receber tudo de novo. Sem versão, segue sem ETag (T06).
    const versao = await lerVersaoDoPainel(supabaseServer, scope.organizationId);
    const etag = versao === null ? null : etagDoPainel(scope, versao);
    const cabecalhos: Record<string, string> = etag ? { ETag: etag, 'Cache-Control': CACHE_DO_PAINEL } : {};
    if (etag && casaComIfNoneMatch(request.headers.get('if-none-match'), etag)) {
      return new NextResponse(null, { status: 304, headers: cabecalhos });
    }

    // Nenhuma destas leituras é embrulhada em try/catch que devolve vazio.
    //
    // A versão anterior capturava cada uma e seguia com `[]` e estatísticas
    // zeradas, respondendo HTTP 200. Quando a consulta de pedidos quebrou por
    // um embed ambíguo, o painel passou a exibir "R$ 0,00" e "0 pedidos" com
    // três pedidos gravados no banco — e ninguém tinha como saber, porque a
    // resposta dizia sucesso.
    //
    // Zero e "não sei" são coisas diferentes. Num painel que mostra dinheiro,
    // confundir as duas é o pior erro possível: falhar em voz alta é a única
    // opção honesta.
    // É esta leitura que abastece Estoque: a foto do ORBITA, quando existe,
    // vira aqui a `imagem_url` apresentada — por URL assinada, gerada agora.
    // As leituras são independentes e correm juntas; qualquer falha derruba a
    // resposta inteira, como antes. Os pedidos são lidos uma vez só e as
    // estatísticas saem da mesma lista (plano de otimização, T05).
    const [produtos, produtosArquivados, clientes, pedidos, categorias] = await Promise.all([
      (async () => comImagemEfetiva(scope, await produtoRepository.getAll(scope), armazenamentoDeImagem))(),
      // A aba "Arquivados" de Estoque: fora do catálogo, mas consultável.
      (async () => comImagemEfetiva(scope, await produtoRepository.getArquivados(scope), armazenamentoDeImagem))(),
      clienteRepository.getAll(scope),
      pedidoRepository.getAllEnriched(scope),
      lerCategorias(scope.organizationId),
    ]);
    const stats = estatisticasDosPedidos(pedidos);

    return NextResponse.json({
      success: true,
      data: {
        categorias,
        pedidos,
        produtos,
        produtosArquivados,
        clientes,
        estatisticas: {
          faturamento30Dias: stats.faturamento30 || 0,
          // A janela anterior, para o painel comparar com um número real em
          // vez do valor fixo que vivia no componente.
          faturamento30DiasAnterior: stats.faturamento30Anterior || 0,
          totalPedidos: stats.total || 0,
          pendentes: stats.pendentes || 0,
          cancelados: stats.cancelados || 0,
          atendidos: stats.atendidos || 0,
        }
      }
    }, { headers: cabecalhos });
  } catch (error: unknown) {
    console.error('Erro ao ler dados do painel:', error);
    const errMsg = error instanceof Error ? error.message : 'Erro ao carregar dados do dashboard';
    return NextResponse.json(
      { success: false, error: errMsg },
      { status: 500 }
    );
  }
}
