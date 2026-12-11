/** Operational real-provider worker for the verified Haux G8 connection. */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { setTimeout as esperar } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { ChatwootAdapter } from '../src/services/chatwoot/chatwootAdapter';
import { criarCanalAiFirst } from '../src/services/chatwoot/canalAiFirst';
import { atendidaAteEntre, consumirAiFirstUmaVez } from '../src/services/chatwoot/workerAiFirst';
import { criarWorkerAiFirstPorInbox } from '../src/services/chatwoot/workerAiFirstPorInbox';
import { fetchMedidoDoSupabase } from '../src/lib/observability/usoDoSupabase';
import { comVariacao, guardarPorTempo, proximaPausaOciosa, renovacaoEspacada } from '../src/services/chatwoot/ritmoDoWorker';
import { lerUltimaRespostaDaConversa } from '../src/services/chatwoot/espelhoChatwootSupabase';
import { lerUltimoEnvioConfirmadoDaConversa } from '../src/services/chatwoot/envioChatwoot';
import { lerModoDoAtendimento, lerUltimaDevolucaoDaConversa } from '../src/services/chatwoot/controleAtendimento';
import { verifyOrganizationScope } from '../src/lib/verifiedOrganizationScope';
import { CONEXAO_HAUX, ORGANIZACAO_HAUX, criarModeloHauxPorAiSdk, lerConfiguracaoHaux } from '../src/services/sac/respostaAutomaticaHaux';
import { criarClassificadorHaux, criarRotaHaux } from '../src/services/sac/provedoresHaux';
import { criarCatalogoComCache } from '../src/services/sac/assistente/catalogo';
import { conhecimentoDe } from '../src/services/sac/assistente/conhecimento';
import { criarLeitorDeProdutos } from '../src/services/sac/assistente/leitorDeProdutos';
import { criarPortaDoConsumidorTriagem } from '../src/services/sac/triagem/consumidorTriagemSupabase';
import { consumirTriagensUmaVez } from '../src/services/sac/triagem/consumidorTriagem';
import { criarVerificadorDoNumero, lerTravaDoNumero, ConfiguracaoDoNumeroDedicado } from '../src/services/sac/numeroDedicadoWhatsApp';
import { criarFonteDoAssistente, type ResultadoDaCarga } from '../src/services/sac/assistente/configuracao/carregarAssistente';
import type { ModeloDeResposta } from '../src/services/sac/gerarResposta';
import { decrypt } from '../src/lib/crypto';

/**
 * O WhatsApp só é atendido no número dedicado do Portal, conferido na Evolution
 * a cada passada. Devolve a trava de cada inbox, ou `null` se a configuração
 * não permite iniciar (inbox extra sem trava): nunca responder num número qualquer.
 */
function travaDoWhatsApp(inboxesConfiguradas: string | undefined, principal: number) {
  const inboxes = inboxesConfiguradas?.split(',').map(Number) ?? [principal];
  const trava = lerTravaDoNumero(process.env, inboxes, principal);
  if (trava._tag === 'Invalida') {
    console.error('Bot Haux: trava do número dedicado do WhatsApp ausente/inválida:', trava.campos.join(', '));
    return null;
  }
  if (trava._tag === 'SemWhatsApp') return () => undefined;
  const verificar = criarVerificadorDoNumero(trava.valor);
  return (inbox: number) => (inbox === trava.valor.HAUX_BOT_WHATSAPP_INBOX ? verificar : undefined);
}

/**
 * Trava da aba Assistente: a inbox precisa estar escolhida pelo cliente, o
 * assistente ligado e, em caixa de WhatsApp, a sessão conectada tem de ser
 * exatamente o número dedicado salvo na tela. A Evolution é infraestrutura da
 * plataforma (URL, instância e chave no ambiente); o número é do cliente.
 */
function travaDaAbaAssistente(inbox: number, carga: ResultadoDaCarga, verificadores: Map<string, () => Promise<boolean>>) {
  if (carga._tag !== 'Pronto') return Promise.resolve(false);
  const caixa = carga.config.canais.inboxes.find((x) => x.id === inbox);
  if (!caixa) return Promise.resolve(false);
  if (caixa.numeroWhatsApp === null) return Promise.resolve(true);
  let verificar = verificadores.get(caixa.numeroWhatsApp);
  if (!verificar) {
    const lido = ConfiguracaoDoNumeroDedicado.safeParse({ ...process.env, HAUX_BOT_WHATSAPP_INBOX: inbox, HAUX_BOT_WHATSAPP_NUMERO: caixa.numeroWhatsApp });
    if (!lido.success) return Promise.resolve(false);
    verificar = criarVerificadorDoNumero(lido.data);
    verificadores.set(caixa.numeroWhatsApp, verificar);
  }
  return verificar();
}

type LerAssistente = () => Promise<ResultadoDaCarga>;

/** Trava por inbox: aba Assistente quando a organização já salvou; senão, a trava antiga do ambiente. */
function criarPodeAtender(lerAssistente: LerAssistente, travaDaInbox: (inbox: number) => (() => Promise<boolean>) | undefined) {
  const verificadores = new Map<string, () => Promise<boolean>>();
  return (inbox: number) => async () => {
    const carga = await lerAssistente();
    if (carga._tag === 'SemConfiguracao') return (await travaDaInbox(inbox)?.()) ?? true;
    return travaDaAbaAssistente(inbox, carga, verificadores);
  };
}

/** Modelo, chave, tom, permissões e conhecimento da aba Assistente; recriado quando o cliente salva uma versão nova. */
function criarRespostaDaAba(lerAssistente: LerAssistente, respostaLegada: ModeloDeResposta,
  leitor: ReturnType<typeof criarLeitorDeProdutos>, parada: AbortSignal): ModeloDeResposta {
  let daAba: { versao: number; modelo: ModeloDeResposta } | null = null;
  return {
    get provedor() { return daAba?.modelo.provedor ?? respostaLegada.provedor; },
    async gerar(instrucoes, entrada, sinal) {
      const carga = await lerAssistente();
      if (carga._tag === 'SemConfiguracao') return respostaLegada.gerar(instrucoes, entrada, sinal);
      if (carga._tag !== 'Pronto') return null;
      if (daAba?.versao !== carga.versao) {
        daAba = { versao: carga.versao, modelo: criarModeloHauxPorAiSdk(carga.modelo, carga.modeloDoCatalogo.provedor, parada, {
          conhecimento: carga.conhecimento, catalogo: criarCatalogoComCache(leitor, carga.conhecimento),
          estilo: carga.estilo, permitidas: carga.permitidas }) };
      }
      return daAba.modelo.gerar(instrucoes, entrada, sinal);
    },
  };
}

type Banco = SupabaseClient;

/** Configuração salva na aba Assistente. Enquanto a organização nunca salvou, vale a configuração antiga (ambiente). */
function fonteDaAbaAssistente(banco: Banco) {
  return criarFonteDoAssistente({
    rpc: async (nome, argumentos) => banco.rpc(nome, argumentos),
    decifrar: (cifrada) => { try { return decrypt(cifrada); } catch { return null; } },
  }, ORGANIZACAO_HAUX);
}

/** Resposta pela configuração antiga: provedores do ambiente e conhecimento versionado no código. */
function respostaLegada(banco: Banco, rota: ReturnType<typeof criarRotaHaux>, parada: AbortSignal) {
  const conhecimento = conhecimentoDe(ORGANIZACAO_HAUX);
  const fonte = conhecimento
    ? { conhecimento, catalogo: criarCatalogoComCache(criarLeitorDeProdutos(banco), conhecimento) }
    : undefined;
  return criarModeloHauxPorAiSdk(rota.modelo, rota.provedor, parada, fonte);
}

/**
 * Adaptador do Chatwoot da conexão do Haux. Membros, credenciais e conexão eram
 * relidos a cada passada para cada inbox; agora uma leitura vale 60 s para todas
 * as inboxes. A conclusão da geração continua revalidando tudo no banco.
 */
function criarResolverDoAdapter(banco: Banco, executor: string, origem: string) {
  return guardarPorTempo(async () => {
    const verificado = await verifyOrganizationScope(banco, { organizationId: ORGANIZACAO_HAUX, actorId: executor });
    if (verificado._tag !== 'OrganizationScopeVerified') return null;
    const adapter = await ChatwootAdapter.forScope(verificado.scope, CONEXAO_HAUX);
    return adapter?.correspondeAOrigemDaProjecao(origem) ? adapter : null;
  }, 60_000);
}

async function iniciar() {
  const config = lerConfiguracaoHaux(process.env);
  if (config._tag === 'Desligado') return;
  if (config._tag !== 'Configurada') {
    console.error('Bot Haux: configuração ausente/inválida:', config.campos.join(', '));
    process.exitCode = 1;
    return;
  }
  const c = config.valor;
  const banco = createClient(c.NEXT_PUBLIC_SUPABASE_URL, c.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: fetchMedidoDoSupabase('bot-haux') } });
  const escopo = { p_org: ORGANIZACAO_HAUX, p_conexao: CONEXAO_HAUX, p_executor: c.CHATWOOT_AI_FIRST_EXECUTOR };
  const travaDaInbox = travaDoWhatsApp(c.HAUX_BOT_INBOXES, c.CHATWOOT_AI_FIRST_INBOX);
  if (travaDaInbox === null) {
    process.exitCode = 1;
    return;
  }
  const lerAssistente = fonteDaAbaAssistente(banco);
  const podeAtender = criarPodeAtender(lerAssistente, travaDaInbox);
  const resolverAdapter = criarResolverDoAdapter(banco, escopo.p_executor, c.CHATWOOT_AI_FIRST_ORIGEM);
  const criarCanal = (inbox: number) => criarCanalAiFirst({ escopo, inbox, tecnico: c.CHATWOOT_AI_FIRST_ADMIN_ID,
    podeAtender: podeAtender(inbox),
    resolver: resolverAdapter,
  });
  const inboxes = c.HAUX_BOT_INBOXES?.split(',').map(Number);
  if (inboxes && !inboxes.includes(c.CHATWOOT_AI_FIRST_INBOX)) throw new Error('Inbox principal ausente.');
  // Renovação do runtime espaçada enquanto segue pronto; as RPCs conferem ativo/pronto_ate.
  const bancoEspacado = renovacaoEspacada(banco);
  const porInbox = inboxes ? criarWorkerAiFirstPorInbox({ escopo, banco: bancoEspacado,
    canais: new Map(inboxes.map(inbox => [inbox, criarCanal(inbox)])),
  }) : null;
  const canal = porInbox?.canal ?? criarCanal(c.CHATWOOT_AI_FIRST_INBOX);
  const bancoDoWorker = porInbox?.banco ?? bancoEspacado;
  const parada = new AbortController();
  const rota = criarRotaHaux(c, parada.signal);
  const resposta = criarRespostaDaAba(lerAssistente, respostaLegada(banco, rota, parada.signal), criarLeitorDeProdutos(banco), parada.signal);
  // Até onde a conversa foi atendida, só com prova: a resposta presente no Chatwoot, o envio confirmado
  // pela outbox (segundos antes do espelho) ou a devolução do atendente. Registrado sem confirmação não conta.
  const daConexao = (e: typeof escopo) => ({ organizacaoId: e.p_org, conexaoId: e.p_conexao });
  const atendidaAte = atendidaAteEntre(
    (e, conversa) => lerUltimaRespostaDaConversa(banco, daConexao(e), conversa),
    (e, conversa) => lerUltimoEnvioConfirmadoDaConversa(banco, daConexao(e), conversa),
    (e, conversa) => lerUltimaDevolucaoDaConversa(banco, e.p_org, conversa));
  const triagem = criarClassificadorHaux(rota);
  const porta = criarPortaDoConsumidorTriagem(banco, escopo);
  const interromper = () => {
    parada.abort();
    void Promise.resolve(banco.rpc('desligar_runtime_ai_first', escopo)).then(({ data, error }) => {
      if (error || data !== true) console.error('Bot Haux: parada local solicitada; fence remoto não confirmado.');
    }).catch(() => console.error('Bot Haux: fence remoto não confirmado.'));
  };
  process.once('SIGINT', interromper);
  process.once('SIGTERM', interromper);
  const workerId = `haux-triagem-${randomUUID()}`;
  let pausaOciosa: number | null = null;
  try {
    while (!parada.signal.aborted) {
      // Pausa só quando a passada não encontrou trabalho: com projeção, geração
      // ou triagem feita, a próxima passada começa logo (a fila da conversa não
      // espera 2 s por etapa). Fences, cotas e idempotência continuam nas RPCs.
      let houveTrabalho = false;
      try {
        const passo = await consumirAiFirstUmaVez({ escopo, canal, banco: bancoDoWorker, habilitado: true, modelo: resposta,
          atendidaAte, modoDoAtendimento: (e, conversa) => lerModoDoAtendimento(banco, e.p_org, conversa) });
        houveTrabalho = passo.estado === 'processado' || ('projecao' in passo && passo.projecao != null);
        if (passo.estado !== 'desligado') {
          const triagens = await consumirTriagensUmaVez(porta, triagem, { workerId, limite: 1, leaseSegundos: 120,
            limiteDiario: c.HAUX_BOT_LIMITE_TRIAGENS_DIA, timeoutMs: 15000, deveParar: () => parada.signal.aborted });
          houveTrabalho ||= triagens.reivindicados > 0;
        }
        console.info('Bot Haux:', passo.estado);
      } catch {
        // Never authorize a dispatch when a provider or control RPC failed.
        await bancoDoWorker.rpc('renovar_worker_ai_first', { ...escopo, p_pronto: false });
        console.error('Bot Haux: passada interrompida; nenhum reenvio forçado.');
      }
      // Sem trabalho, a pausa cresce de 2 s até 10 s; com trabalho, volta ao início.
      pausaOciosa = houveTrabalho ? null : proximaPausaOciosa(pausaOciosa);
      await esperar(pausaOciosa === null ? 100 : comVariacao(pausaOciosa), undefined, { signal: parada.signal }).catch(() => undefined);
    }
  } finally {
    await bancoDoWorker.rpc('renovar_worker_ai_first', { ...escopo, p_pronto: false });
  }
}

void iniciar().catch(() => { console.error('Bot Haux: falha de inicialização.'); process.exitCode = 1; });
