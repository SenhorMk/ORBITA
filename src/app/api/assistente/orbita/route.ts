import { checkRateLimit, DEFAULT_RATE_LIMIT_POLICIES, rateLimitDenialStatus } from '@/lib/rateLimit';
import { createSupabaseRateLimitStore } from '@/lib/rateLimitStore';
import { resolveVerifiedOrganizationScope } from '@/lib/requestOrganizationContext';
import { supabaseServer } from '@/lib/supabaseServer';
import { escopoTemCapacidade } from '@/lib/verifiedOrganizationScope';
import { lerSaldoDoProduto } from '@/repositories/leituraDeEstoqueAdministrativo';
import { IntervaloComMuitosRegistros, leiturasDoAssistente } from '@/repositories/leiturasDoAssistenteOrbita';
import { consultarAssistente } from '@/services/assistenteAdministrativo/consultarAssistenteOrbita';
import { pedidoAssistente, type RespostaAssistente } from '@/services/assistenteAdministrativo/contratoAssistenteOrbita';
import { selecionarFerramenta } from '@/services/assistenteAdministrativo/selecionarFerramenta';
import { executarAgente } from '@/services/assistenteAdministrativo/agente/agenteDoAssistente';
import { leiturasDoAgente } from '@/services/assistenteAdministrativo/agente/leiturasDoAgente';
import { bling } from '@/services/bling';
import { edicoesDeProdutosDoAssistente } from '@/services/assistenteAdministrativo/adaptadorDeEdicao';
import { criarEdicaoDeProdutos } from '@/services/assistenteAdministrativo/editarProdutos';
import { proporEstoqueEmLote } from '@/services/assistenteAdministrativo/estoqueEmLote';
import { criarAcoesDoPainel } from '@/services/assistenteAdministrativo/acoes/acoesDoPainel';
import { acoesDoPainelDoAssistente } from '@/services/assistenteAdministrativo/acoes/adaptadorDasAcoes';
import { rotasDoPainel } from './rotasDoPainel';

/** Lotes possuem leituras e escritas sequenciais com limite por chamada. */
export const maxDuration = 300;

const dataDeSaoPaulo = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });

function responder(resposta: RespostaAssistente, status = 200) {
  return Response.json(resposta, { status, headers: { 'Cache-Control': 'no-store' } });
}

function pedeDadosPessoais(pergunta: string) {
  return /\b(?:cpf|cnpj|telefone|celular|email|e-mail|endere[cç]o|documento pessoal|whatsapp)\b/iu.test(pergunta)
    || /[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b|\(\d{2}\)\s*\d{4,5}[- ]?\d{4}/iu.test(pergunta);
}

export async function POST(request: Request) {
  const sessao = await resolveVerifiedOrganizationScope(request);
  if (sessao._tag !== 'RequestScopeResolved') return sessao.response;
  const { scope } = sessao;
  if (!escopoTemCapacidade(scope, 'organization:access')) return responder({ mensagem: 'Acesso ao assistente não autorizado.' }, 403);
  if (process.env.ORBITA_ASSISTENTE_ADMIN_ENABLED !== 'true') {
    return responder({ mensagem: 'O Assistente ORBITA ainda não foi habilitado neste ambiente.' }, 503);
  }
  const entrada = pedidoAssistente.safeParse(await request.json().catch(() => null));
  if (!entrada.success) return responder({ mensagem: 'Escreva um pedido de até 4500 caracteres.' }, 400);
  if (entrada.data.organizacaoEsperada !== scope.organizationId) return responder({
    mensagem: 'A organização ativa mudou. Abra o assistente na organização atual.',
  }, 409);

  const { pergunta } = entrada.data;
  // Trocas com dados pessoais saem da memória, como a própria pergunta sairia.
  const historico = entrada.data.historico.filter(t => !pedeDadosPessoais(t.pergunta) && !pedeDadosPessoais(t.resposta));
  const anteriores = historico.map(t => t.pergunta);
  if (pedeDadosPessoais(pergunta)) return responder({
    mensagem: 'Consulte dados pessoais na área de clientes com as permissões da sua conta. Aqui posso consultar vendas, estoque e pedidos.',
  });

  const limite = await checkRateLimit(createSupabaseRateLimitStore(supabaseServer), 'assistente_orbita',
    scope.organizationId + ':' + scope.actorId, DEFAULT_RATE_LIMIT_POLICIES.assistente_orbita);
  if (limite._tag !== 'RateLimitAllowed') return responder({
    mensagem: limite._tag === 'RateLimitBlocked' ? 'Limite de perguntas atingido. Tente novamente em um minuto.'
      : 'O assistente está indisponível. Tente novamente em instantes.',
  }, rateLimitDenialStatus(limite));

  const hoje = dataDeSaoPaulo.format(new Date());
  try {
    // Agente de várias etapas (lê dados para resolver referências); se falhar ou estiver desligado, o seletor de uma etapa.
    let decisao: Awaited<ReturnType<typeof executarAgente>> = null;
    if (process.env.ORBITA_ASSISTENTE_AGENTE_ENABLED !== 'false') {
      // Montagem dentro da função: até uma falha ao preparar as leituras cai no seletor, nunca no erro 503.
      decisao = await (async () => executarAgente({
        pergunta, hoje, historico, sinal: AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
        leituras: leiturasDoAgente(supabaseServer, bling.forVerifiedOrganization(scope), scope),
      }))().catch(() => null);
    }
    const sinal = AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]);
    const ferramenta = decisao?.ferramenta ?? await selecionarFerramenta(pergunta, hoje, sinal, historico);
    // O que o servidor encontrou nas leituras do agente conta como citado (só isso, além do que a pessoa escreveu).
    const contexto = decisao?.contextoVerificado.length ? [...anteriores, 'Dados verificados pelo ORBITA: ' + decisao.contextoVerificado.join(' | ')] : anteriores;
    const altera = ferramenta.acao === 'editar_produtos' || ferramenta.acao === 'estoque_em_lote' || ferramenta.acao === 'trocar_trecho_nome'
      || ferramenta.acao === 'criar_contato' || ferramenta.acao === 'mudar_situacao_pedidos';
    if (altera) {
      if (!escopoTemCapacidade(scope, 'organization:manage')) return responder({ mensagem: 'Alterações pelo assistente exigem permissão de gestão.' }, 403);
      if (process.env.ORBITA_ASSISTENTE_EDICAO_PRODUTOS_ENABLED !== 'true') return responder({ mensagem: 'As alterações pelo assistente ainda não estão habilitadas neste ambiente.' }, 503);
    }
    if (ferramenta.acao === 'criar_contato' || ferramenta.acao === 'mudar_situacao_pedidos') {
      const acoes = criarAcoesDoPainel(acoesDoPainelDoAssistente(supabaseServer, bling.forVerifiedOrganization(scope), scope, request, rotasDoPainel));
      return responder(ferramenta.acao === 'criar_contato'
        ? await acoes.proporContato(scope, ferramenta, pergunta, contexto)
        : await acoes.proporSituacao(scope, ferramenta, pergunta, contexto));
    }
    if (ferramenta.acao === 'editar_produtos' || ferramenta.acao === 'estoque_em_lote' || ferramenta.acao === 'trocar_trecho_nome') {
      const portas = edicoesDeProdutosDoAssistente(supabaseServer, bling.forVerifiedOrganization(scope));
      if (ferramenta.acao === 'trocar_trecho_nome') return responder(await criarEdicaoDeProdutos(portas).proporTrocaNoNome(scope, ferramenta, pergunta, contexto));
      return responder(ferramenta.acao === 'estoque_em_lote'
        ? await proporEstoqueEmLote(portas, scope, ferramenta, pergunta, contexto)
        : await criarEdicaoDeProdutos(portas).propor(scope, ferramenta, pergunta, contexto));
    }
    const resposta = await consultarAssistente(ferramenta, pergunta, hoje, {
      leituras: leiturasDoAssistente(supabaseServer, scope, sinal),
      estoque: referencia => lerSaldoDoProduto(supabaseServer, scope, referencia),
      detalheBling: id => bling.forVerifiedOrganization(scope).getPedido(id, sinal),
    }, contexto);
    return responder(resposta);
  } catch (erro) {
    if (erro instanceof IntervaloComMuitosRegistros) {
      return responder({ mensagem: 'A consulta tem registros demais para calcular com segurança. Use um período menor ou o painel correspondente.' });
    }
    return responder({ mensagem: 'Não consegui consultar os dados agora. Tente novamente em instantes.' }, 503);
  }
}
