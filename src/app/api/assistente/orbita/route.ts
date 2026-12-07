import { checkRateLimit, DEFAULT_RATE_LIMIT_POLICIES, rateLimitDenialStatus } from '@/lib/rateLimit';
import { createSupabaseRateLimitStore } from '@/lib/rateLimitStore';
import { resolveVerifiedOrganizationScope } from '@/lib/requestOrganizationContext';
import { supabaseServer } from '@/lib/supabaseServer';
import { escopoTemCapacidade, type VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import { lerCatalogoComSaldo } from '@/repositories/leituraDeEstoqueAdministrativo';
import { IntervaloComMuitosRegistros, leiturasDoAssistente } from '@/repositories/leiturasDoAssistenteOrbita';
import { consultarAssistente } from '@/services/assistenteAdministrativo/consultarAssistenteOrbita';
import { pedidoAssistente, type FerramentaAssistente, type RespostaAssistente } from '@/services/assistenteAdministrativo/contratoAssistenteOrbita';
import { buscarParecidos } from '@/services/assistenteAdministrativo/rankingDeProdutos';
import { limiteDoProvedor, selecionarFerramenta, tipoDaFalha } from '@/services/assistenteAdministrativo/selecionarFerramenta';
import { consultarComAgente, precisaConsultar } from '@/services/assistenteAdministrativo/agente/agenteDoAssistente';
import { registrarFalhaInterna } from '@/lib/observability/falhaInterna';
import { logger } from '@/lib/observability/logger';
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

/** Ações com prévia assinada executadas pelas rotas do painel. */
const ACOES_DO_PAINEL: ReadonlySet<string> = new Set([
  'criar_contato', 'mudar_situacao_pedidos', 'alterar_preco', 'alterar_cadastro_produto', 'arquivar_produto', 'emitir_nfe', 'excluir_contato', 'lancar_despesa',
]);

type Etapa = 'agente' | 'seletor' | 'acao' | 'edicao' | 'consulta';
type Execucao = {
  readonly request: Request; readonly scope: VerifiedOrganizationScope; readonly pergunta: string; readonly hoje: string;
  readonly sinal: AbortSignal; readonly contexto: readonly string[]; readonly marcar: (etapa: Etapa) => void;
};

/** Executa a ferramenta escolhida: prévia de ação, prévia de edição ou consulta. */
async function executar(ferramenta: FerramentaAssistente, { request, scope, pergunta, hoje, sinal, contexto, marcar }: Execucao): Promise<Response> {
  const altera = ferramenta.acao === 'editar_produtos' || ferramenta.acao === 'estoque_em_lote' || ferramenta.acao === 'trocar_trecho_nome'
    || ACOES_DO_PAINEL.has(ferramenta.acao);
  if (altera) {
    if (!escopoTemCapacidade(scope, 'organization:manage')) return responder({ mensagem: 'Alterações pelo assistente exigem permissão de gestão.' }, 403);
    if (process.env.ORBITA_ASSISTENTE_EDICAO_PRODUTOS_ENABLED !== 'true') return responder({ mensagem: 'As alterações pelo assistente ainda não estão habilitadas neste ambiente.' }, 503);
  }
  if (ACOES_DO_PAINEL.has(ferramenta.acao)) {
    marcar('acao');
    const acoes = criarAcoesDoPainel(acoesDoPainelDoAssistente(supabaseServer, bling.forVerifiedOrganization(scope), scope, request, rotasDoPainel));
    const mais = acoes.complementares;
    switch (ferramenta.acao) {
      case 'criar_contato': return responder(await acoes.proporContato(scope, ferramenta, pergunta, contexto));
      case 'mudar_situacao_pedidos': return responder(await acoes.proporSituacao(scope, ferramenta, pergunta, contexto));
      case 'alterar_preco': return responder(await mais.proporPreco(scope, ferramenta, pergunta, contexto));
      case 'alterar_cadastro_produto': return responder(await mais.proporCadastro(scope, ferramenta, pergunta, contexto));
      case 'arquivar_produto': return responder(await mais.proporArquivar(scope, ferramenta, pergunta, contexto));
      case 'emitir_nfe': return responder(await mais.proporNfe(scope, ferramenta, pergunta, contexto));
      case 'excluir_contato': return responder(await mais.proporExcluirContato(scope, ferramenta, pergunta, contexto));
      case 'lancar_despesa': return responder(await mais.proporDespesa(scope, ferramenta, pergunta, contexto));
    }
  }
  if (ferramenta.acao === 'editar_produtos' || ferramenta.acao === 'estoque_em_lote' || ferramenta.acao === 'trocar_trecho_nome') {
    marcar('edicao');
    const portas = edicoesDeProdutosDoAssistente(supabaseServer, bling.forVerifiedOrganization(scope));
    if (ferramenta.acao === 'trocar_trecho_nome') return responder(await criarEdicaoDeProdutos(portas).proporTrocaNoNome(scope, ferramenta, pergunta, contexto));
    return responder(ferramenta.acao === 'estoque_em_lote'
      ? await proporEstoqueEmLote(portas, scope, ferramenta, pergunta, contexto)
      : await criarEdicaoDeProdutos(portas).propor(scope, ferramenta, pergunta, contexto));
  }
  marcar('consulta');
  return responder(await consultarAssistente(ferramenta, pergunta, hoje, {
    leituras: leiturasDoAssistente(supabaseServer, scope, sinal),
    estoque: async referencia => buscarParecidos(referencia, await lerCatalogoComSaldo(supabaseServer, scope)),
    detalheBling: id => bling.forVerifiedOrganization(scope).getPedido(id, sinal),
  }, contexto));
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
  /** Onde a pergunta estava quando falhou: vai para o log de diagnóstico. */
  let etapa: Etapa = 'agente';
  try {
    // 1) Agente de consulta: lê dados para resolver referências ("o pedido do Wagner"). Falhou ou desligado: segue sem.
    let consulta: Awaited<ReturnType<typeof consultarComAgente>> = null;
    if (process.env.ORBITA_ASSISTENTE_AGENTE_ENABLED !== 'false' && precisaConsultar(pergunta)) {
      // Montagem dentro da função: até uma falha ao preparar as leituras segue sem consulta, nunca no erro 503.
      consulta = await (async () => consultarComAgente({
        pergunta, historico, sinal: AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]),
        leituras: leiturasDoAgente(supabaseServer, bling.forVerifiedOrganization(scope), scope),
      }))().catch(() => null);
    }
    // 2) Decisão com saída estruturada, recebendo o que foi consultado.
    etapa = 'seletor';
    const sinal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]);
    const ferramenta = await selecionarFerramenta(pergunta, hoje, sinal, historico, consulta?.resumo ?? '');
    // O que o servidor encontrou nas leituras conta como citado (só isso, além do que a pessoa escreveu).
    const contexto = consulta?.contextoVerificado.length ? [...anteriores, 'Dados verificados pelo ORBITA: ' + consulta.contextoVerificado.join(' | ')] : anteriores;
    return await executar(ferramenta, { request, scope, pergunta, hoje, sinal, contexto, marcar: e => { etapa = e; } });
  } catch (erro) {
    if (erro instanceof IntervaloComMuitosRegistros) {
      return responder({ mensagem: 'A consulta tem registros demais para calcular com segurança. Use um período menor ou o painel correspondente.' });
    }
    // Nunca mais uma falha muda: o motivo vai para o log (sem a pergunta, que pode ter dados do cliente).
    registrarFalhaInterna('assistente.orbita', erro, { organizacaoId: scope.organizationId });
    logger.warn('assistente.orbita.diagnostico', { subsystem: 'app', organizacaoId: scope.organizationId, etapa, ...tipoDaFalha(erro) });
    if (limiteDoProvedor(erro)) return responder({ mensagem: 'A IA atingiu o limite de uso por minuto. Tente de novo em 30 segundos.' }, 503);
    return responder({ mensagem: 'Não consegui consultar os dados agora. Tente novamente em instantes.' }, 503);
  }
}
