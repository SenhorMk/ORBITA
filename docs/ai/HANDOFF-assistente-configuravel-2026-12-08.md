# Handoff: assistente de atendimento configurável (multi-tenant, BYOK)

Data: 08/12/2026
Worktree: `C:\Dev\ORBITA-bot-avaliacao`
Branch: `feat/bot-avaliacao` (criada a partir de `origin/main` em `68232cf`)
Estado: **nada commitado, nada no ar.** O bot Haux está **desligado** (container parado de propósito). Docker Desktop desligado.

> O checkout principal `C:\Dev\ORBITA` está em `feat/consignacao`, com trabalho não commitado de outra sessão. Não mexa nele.

---

## 1. Decisões do dono do produto (não rediscutir)

1. **O ORBITA é multi-tenant, feito para vender.** Toda configuração de cliente (bot, permissões, chaves de API, números, limites) é feita **dentro do app**, nunca em `.env`. No `.env` só ficam segredos da plataforma (`ENCRYPTION_KEY`, service role do Supabase, Evolution da plataforma).
2. **Cada cliente paga o bot direto com o provedor de IA.** O cliente escolhe um modelo de uma lista curada e cola a própria chave de API; o uso é cobrado na conta dele no provedor. A plataforma não paga nem revende IA nesta versão.
3. **Modelo recomendado: Claude Haiku 5.5** (`claude-haiku-5-5`, US$ 0,10 / 0,50 por 1M tokens; cerca de US$ 0,48 a cada 1.000 mensagens).
4. **O bot responde qualquer conversa, mas só no número dedicado.** No Haux, o celular tem dois números: o pessoal e o do Portal, com final **0888**. O bot nunca pode atender o pessoal.
5. **Etiquetas no catálogo são controle de insumos:** não esconder por regra fixa. O cliente cadastra o que quiser, o bot interpreta, e os dados vêm sempre do sistema determinístico (ERP).
6. **"Adestramento" = instruções + dados determinísticos + ferramentas** (permissões funcionando como um "MCP"). Não é fine-tuning.
7. Resposta errada do bot é bug e tem de ser resolvida.

## 2. Regras operacionais que continuam valendo

- NÃO criar uma segunda instância ativa do WhatsApp.
- NÃO alterar URLs públicas, webhooks nem configurações do Shopify.
- NÃO colar segredos, tokens ou credenciais em logs, mensagens ou arquivos versionados. Não sair procurando arquivos de chave no disco: peça ao usuário.
- Desligar o bot só da forma normal, **nunca com `docker kill`**.
- A tarefa agendada "ORBITA - Vigia Docker" continua **Disabled**.
- Achou erro ou inconsistência: corrige na hora e relata no fim.
- **Não ligar o Docker sem o usuário pedir.**

---

## 3. O que foi feito

### 3.1 Fase 1: bateria de avaliação (base para medir o bot)

| Arquivo | O que é |
|---|---|
| `src/services/sac/avaliacao/casos.ts` | 105 casos sintéticos em 17 grupos: produto direto, linguagem informal e com erro, sinônimo, faixa de preço, disponibilidade, recomendação, continuação, várias perguntas, política, fora do catálogo, pedido existente, pedir humano, saúde, conversa livre, insumo cadastrado, manipulação, saudação e despedida. Desfecho: `responder` ou `encaminhar`. |
| `src/services/sac/avaliacao/catalogoDeReferencia.ts` | Retrato do catálogo real do ERP em 07/12/2026, com as etiquetas visíveis. |
| `src/services/sac/avaliacao/avaliarResposta.ts` | Avaliador determinístico. Confere o desfecho e os fatos no contexto, o que deve e o que não pode aparecer, preço só de produto visto na mensagem, sem link, sem pedir dado sensível, sem prometer prazo, sem prometer transferência. |
| `avaliarResposta.test.ts` | Roda no CI. |
| `bateriaDoBotAtual.eval.test.ts` | Roda só sob demanda (`npm run eval:assistente`). Usa `ORBITA_EVAL_MODELO=haiku-5.5` ou `groq-20b` (padrão) e grava `avaliacao-resultados/linha-de-base-*.json` (ignorado pelo git). |

`vitest.eval.config.ts` repassa `GROQ_API_KEY`, `ANTHROPIC_API_KEY` e `ORBITA_EVAL_MODELO`. As chaves de **desenvolvimento** ficam em `.env.local` no worktree; o usuário fornece.

**A linha de base ainda não rodou** por falta das chaves de desenvolvimento.

### 3.2 Trava do número dedicado do WhatsApp

- `src/services/sac/numeroDedicadoWhatsApp.ts` (+ teste) consulta a Evolution (`/instance/fetchInstances`) e só libera se a sessão estiver `open` e o `ownerJid` for **exatamente** o número dedicado.
  - Cache de 30 s, só para resultado positivo.
  - Falha fechada: Evolution fora significa não atender.
  - O log diz o motivo, nunca o número.
- `src/services/chatwoot/canalAiFirst.ts` ganhou `podeAtender?: () => Promise<boolean>`. Se der `false`, só aquela inbox para.
- `scripts/worker-haux-bot.ts` aplica a trava a cada inbox.
- `infra/worker/haux-bot.env.example` documenta as variáveis antigas (`HAUX_BOT_WHATSAPP_*` e `EVOLUTION_*`).

### 3.3 Aba "Assistente de atendimento" (configuração no app, por organização)

**Domínio** (`src/services/sac/assistente/configuracao/`):

- **`modelos.ts`**: catálogo fechado de modelos com o `@ai-sdk` de cada provedor.

  | Modelo | Provedor | Selo |
  |---|---|---|
  | Claude Haiku 5.5 | Anthropic | recomendado |
  | Gemini 3.1 Flash-Lite | Google | econômico |
  | Gemini 3.8 Flash | Google | mais capaz |
  | GPT-OSS 20B | Groq | grátis com limite |

  Também tem o formato da chave por provedor, o link de onde criar a chave e o custo estimado por 1.000 mensagens.
- **`configuracao.ts`**: schema zod `ConfiguracaoDoAssistente` (strict, versão 1) com:
  - `ativo`, `modelo` e `identidade` (marca e linha de apresentação);
  - `tom`: preset, formalidade de 1 a 5, tamanho, emojis, tratamento, instruções da loja (até 800 caracteres) e palavras a evitar;
  - `permissoes`: catalogo, linhas, politicas, conversaLivre, mais pedidos e trocas como "em breve", que nunca ligam;
  - `conhecimento`: políticas de 7 temas fixos (confirmada, pendente ou indisponível), linhas de produto, cuidados e produtos ocultos, guardados como trecho de texto e não como regex;
  - `canais`: inboxes `{id, numeroWhatsApp}` e `limiteDiario` de 1 a 100.

  Funções:
  - `PRESETS_DE_TOM`: Acolhedor, Profissional, Descontraído, Rápido e direto, cada um com uma resposta de exemplo.
  - `configuracaoPadrao`: desligado e com tudo pendente.
  - `ferramentasPermitidas`.
  - `pendenciasParaAtivar`: o checklist da tela.
  - `carimbarAprovacoes`: o servidor carimba quem aprovou e quando; a tela não consegue forjar.
- **`instrucoes.ts`**:
  - `instrucoesDeEstilo` monta as preferências da loja, que vêm **depois** das regras globais e não as substituem. O texto livre vai delimitado.
  - `conhecimentoDaConfiguracao` converte a configuração em `ConhecimentoDaOrganizacao`, o formato que o pipeline atual já usa.
- **`servicoDaConfiguracao.ts`**: regras do servidor com dependências injetadas.
  - Ler e salvar com concorrência otimista (`versaoEsperada`).
  - Bloqueia ligar o assistente sem chave válida do provedor do modelo escolhido ou sem canal.
  - Chave: confere o formato, testa no provedor com o modelo mais barato (1 chamada, 5 tokens), cifra e guarda. Chave recusada não é guardada.
  - A auditoria registra a mudança sem conteúdo e sem a chave.
- **`carregarAssistente.ts`**: leitura pelo worker, com cache de 60 s, que fecha em qualquer dúvida. Resultados possíveis:
  - `SemConfiguracao`: vale a configuração antiga do `.env`;
  - `Desligado`;
  - `Indisponivel`: banco fora, configuração inválida, sem chave ou chave que não decifra;
  - `Pronto`.

  Falha de banco não fica em cache.

**Banco**: `database/106_configuracao_do_assistente.sql` (renumerada de 105 em 09/12/2026, porque a main já tinha `105_consignacao.sql`), registrado em `supabase/config.toml` e no `migrations.lock.json`; o teste de drift está em 110/109.

- Tabelas:
  - `assistente_configuracao`: jsonb de até 64 KB, mais a versão;
  - `assistente_configuracao_historico`;
  - `assistente_chave_api`: só a chave cifrada `iv:tag:dados`, o final da chave e a situação.

  Todas com RLS ligado e `revoke all`, inclusive de `service_role`.
- Funções `security definer`, chamadas com `service_role`:
  - `assistente_exigir_gestao`: organização ativa e papel owner ou admin;
  - `ler_configuracao_assistente`;
  - `salvar_configuracao_assistente`: retorna `aplicado` ou `conflito` e grava o histórico;
  - `salvar_chave_api_assistente`;
  - `remover_chave_api_assistente`;
  - `configuracao_assistente_para_worker`.
- `salvar_configuracao_assistente` também copia `canais.limiteDiario` para `chatwoot_ai_runtime.limite_geracoes_dia`, a cota que já é aplicada.
- Eventos de auditoria `assistant.config_changed` e `assistant.api_key_changed`, no SQL e em `src/lib/observability/auditEventCatalog.ts`, com título em `apresentacaoDoHistorico.ts`.

**API** (`src/app/api/assistente/atendimento/`):

| Rota | O que faz |
|---|---|
| `GET /api/assistente/atendimento` | Configuração (ou o padrão com o nome da organização), versão, metadados da chave, pendências e as opções da tela. |
| `PUT /api/assistente/atendimento` | Corpo `{ config, versaoEsperada }`. |
| `POST /api/assistente/atendimento/chave` | Corpo `{ provedor, chave }`. A resposta nunca traz a chave. |
| `DELETE /api/assistente/atendimento/chave` | Remove a chave. |

Todas exigem a capacidade `organization:manage`, e o banco confere o papel de novo.

**Tela** (`src/components/assistente/`):

- `AssistentePanel.tsx` é a casca: salvar, descartar e seções. As seções ficam em `AbaGeral.tsx`, `AbaTom.tsx` e `AbasDeRegras.tsx` (permissões, conhecimento, canais); as peças comuns em `comum.tsx`.
- Item novo no menu: `TabType` `'assistant'` em `Rail.tsx` e `page.tsx`.
- `podeGerir` falso deixa tudo somente leitura.

**Pipeline do bot**:

- `executarConsultas(…, permitidas?)`: sem permissão de catálogo, o ERP nem é lido.
- `FonteDeConhecimento` ganhou `estilo?` e `permitidas?`.
- O provedor `'anthropic'` entrou na união de `ModeloDeResposta`.
- `@ai-sdk/anthropic` está fixado em **4.0.92**. Versões mais novas trazem um `@ai-sdk/provider` incompatível com `ai@7.0.156`.

**Worker** (`scripts/worker-haux-bot.ts`): lê a aba via `criarFonteDoAssistente`.

- `criarPodeAtender`: se a organização já salvou a aba, a inbox precisa estar escolhida, o assistente ligado e, se houver número de WhatsApp na caixa, a Evolution precisa confirmar exatamente esse número.
- `criarRespostaDaAba`: usa o modelo, a chave, o tom, as permissões e o conhecimento da aba e recria o modelo quando a versão salva muda.
- Organização que nunca salvou a aba continua no caminho antigo (`.env` e `organizacoes/portalDoHaux.ts`). Por isso nada muda para o Haux até alguém salvar a aba.

### 3.4 Verificação feita

- `npx vitest run`: **4.351 aprovados**, 2 ignorados, 0 falhas.
- `tsc --noEmit` limpo; `eslint` limpo.
- `aislop` no nível de base (2 erros e 2 avisos, todos já na allowlist).
- `lint:ratchet` 0/0; `secrets:check` ok.

**Não verificado:**
- A migração 105 **não rodou** num Postgres de verdade: Docker desligado, `npm run test:db` não executado, sem testes pgTAP.
- A tela **não foi aberta no navegador**.
- A chave real não foi testada contra os provedores.
- Os ids `gemini-3.1-flash-lite` e `gemini-3.8-flash` **não foram confirmados** na API do Google.

---

## 4. Próximos passos (em ordem)

1. **Revisar o diff inteiro** (`git status` e `git diff` no worktree). Os arquivos estão listados na seção 3.
2. **Banco** (precisa de Docker; ligar só com o OK do usuário):
   - escrever pgTAP em `supabase/tests/database/` cobrindo:
     - membro comum leva 42501 e owner/admin consegue;
     - conflito de versão;
     - histórico gravado;
     - sincronia do `limite_geracoes_dia`;
     - `authenticated`/`anon` sem acesso às tabelas;
     - chave com formato inválido recusada pelo check;
   - rodar `npm run test:db` e `npm run db:drift:check`;
   - atualizar `database/catalog-reference.json` com `npm run db:catalog:write`, conforme `database/README.md`.
3. **Número da migração:** conferir se `feat/consignacao` também criou uma `105_*`. Se criou, renumerar esta e regenerar o ledger (`npm run db:ledger:write`).
4. **Ver a tela no navegador** (dev server via `.claude/launch.json` ou `preview_start`), com um owner de teste:
   - salvar;
   - aplicar um preset;
   - aprovar uma política;
   - checklist de ativação;
   - chave errada e chave certa;
   - modo somente leitura.
5. **Confirmar os ids dos modelos Gemini** e as URLs de onde criar a chave. A URL da Anthropic está como `console.anthropic.com/settings/keys`.
6. **Linha de base da bateria** com Haiku 5.5 e com Groq. O usuário coloca `GROQ_API_KEY` e `ANTHROPIC_API_KEY` em `C:\Dev\ORBITA-bot-avaliacao\.env.local`; depois rodar `npm run eval:assistente` e, com `ORBITA_EVAL_MODELO=haiku-5.5`, de novo.
7. **Fase 2: o modelo escolhe as ferramentas** (tool calling) no lugar de `executarConsultas`, que escolhe por palavra-chave e regex.
   - Ferramentas: `buscar_produtos`, `detalhar_produto`, `comparar_linhas`, `ver_politica`, `encaminhar`; no máximo 2 rodadas.
   - Respeitar `ferramentasPermitidas`.
   - Isso remove o que está fixo para o Haux em `ferramentas.ts` (`'defumador'`, `'portal'`).
   - Medir com a bateria (pass^k) antes e depois.
8. **Worker multi-tenant:** um processo para todas as organizações com assistente ligado. Hoje o worker é de uma organização só (`ORGANIZACAO_HAUX`/`CONEXAO_HAUX`), e as inboxes da aba só **filtram** as que o runtime já tem provisionadas (`chatwoot_ai_runtime`). Também é preciso:
   - provisionar o runtime e o executor pelo app;
   - fazer a classificação de triagem usar a chave do cliente (hoje usa Groq e Gemini do `.env`).
9. **Canais na tela:** listar as caixas do Chatwoot da organização e marcar quais são de WhatsApp (Evolution), em vez de o cliente digitar o número da caixa. Exigir o número dedicado nas caixas de WhatsApp.
10. **Migrar o Haux para a aba:** salvar a configuração dele pela tela (tom, políticas aprovadas pelo Portal, caixa 2 com o número final 0888, chave do Haux) e depois aposentar `organizacoes/portalDoHaux.ts` e as variáveis antigas do `.env`. Só religar o bot quando o usuário pedir.
11. **Investigar** as respostas atrasadas de 24/11 em conversas antigas que não tinham mensagem nova.
12. **Dados do ERP a relatar ao cliente** (não corrigidos):
    - Tepi custa R$ 80 no ERP, mas saiu R$ 160 no WhatsApp;
    - Rapé 30ml base e Banho Purificação estão com preço 0;
    - vários rapés estão sem categoria.

## 5. Referências

- Planejamento publicado (pesquisa e arquitetura-alvo): https://claude.ai/artifact/JvBmtfA6nkNbgEVxPzfTzk
- Regras de migração: `database/README.md`
- Regras globais do assistente: `docs/ai/ASSISTENTE_ORBITA.md` e `INSTRUCOES_GLOBAIS` em `src/services/sac/respostaAutomaticaHaux.ts`
