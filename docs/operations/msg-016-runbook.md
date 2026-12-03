# Fotos do cliente em quarentena (MSG-016) — migration 105_evidencias_foto_sac.sql

Foto que a cliente manda no atendimento vira **evidência privada**. Fica em
quarentena até um worker baixá-la da instância Chatwoot da conexão, conferir
formato e tamanho, passar no antivírus e gravar uma cópia nova, sem metadados,
no bucket privado `sac-evidencias`. O atendente vê só a cópia limpa, por URL
assinada de 60 s, ou o motivo de a foto ter sido recusada.

**Só dados sintéticos até o MSG-021.** Nada sai para análise por visão: isso é o
MSG-017, e só depois de `limpa`.

## 1. Caminho

```text
Chatwoot entrega message_created com attachments (assinado, MSG-005)
  → inbox guarda o payload minimizado: id, file_type, data_url, file_size
worker da inbox (MSG-006) aplica o evento
  → gatilho tg_sac_evidencias_do_evento, na MESMA transação:
    só mensagem incoming do contact desta conexão; só file_type image;
    até 3 por mensagem (a 4ª em diante nasce rejeitada); tamanho declarado
    acima de 5 MiB ou URL que não é http(s) já nasce rejeitada
worker de evidências (npm run worker:evidencias)
  → reivindicar_evidencias_sac        lease + fencing; esgotadas viram rejeitadas
  → origem da conexão                 api_url da credencial (+ SAC_EVIDENCIAS_ORIGENS_EXTRAS)
  → baixarComPolitica                 cada salto na lista de origens; IP conferido
                                      na resolução usada para conectar; até 5 MiB
  → primeiros bytes                   JPEG/PNG/WebP, sem decodificar
  → ClamAV (clamd INSTREAM)           antes de qualquer decodificador
  → sharp                             cabeçalho, dimensões (≤ 8192 px, ≤ 40 MP),
                                      decodificação inteira, cópia WebP sem EXIF
  → Storage sac-evidencias            <org>/<evidencia>.webp, sobrescreve (upsert)
  → concluir_evidencia_sac            grava o desfecho com fencing
cockpit: GET /api/sac/evidencias?conversaId=…   → painel "Fotos"
         DELETE /api/sac/evidencias?evidenciaId=… (só organization:manage)
```

| Peça | Onde |
|---|---|
| Evidências e fila de remoção | `sac_evidencias`, `sac_objetos_a_remover` (sem privilégio direto, nem para `service_role`) |
| Funções | `reivindicar_evidencias_sac`, `concluir_evidencia_sac`, `reivindicar_remocoes_objetos_sac`, `concluir_remocao_objeto_sac`, `listar_evidencias_da_conversa_sac`, `excluir_evidencia_sac` (só `service_role`) |
| Download seguro | `src/services/sac/evidencias/baixadorSeguro.ts` |
| Antivírus | `src/services/sac/evidencias/antivirusClamav.ts` |
| Imagem | `src/services/sac/evidencias/imagemDaEvidencia.ts` |
| Ordem do processo | `src/services/sac/evidencias/processarEvidencia.ts` |
| Worker | `consumidorEvidencias.ts`, `consumidorEvidenciasSupabase.ts`, `workerEvidencias.ts`, `scripts/worker-evidencias-sac.ts` |
| Contrato | `src/lib/integrations/contratoDasEvidencias.ts` (HTTP v1) |
| Tela | `src/components/mensageria/PainelDasFotos.tsx` |
| Bucket | `src/lib/config/sacEvidenciasBucket.json` (privado, só WebP, 5 MiB) |

## 2. Regras

- **O original não é guardado.** Os bytes baixados passam pela memória do
  worker e do clamd; o que fica é a cópia recodificada. Isso tira EXIF
  (localização, aparelho), perfis e qualquer dado colado depois da imagem.
- **SSRF.** A URL vem do payload assinado, mas cada salto tem de ter a origem
  exata da instância da conexão (ou de uma origem extra configurada). Endereço
  interno (loopback, privado, link-local, metadata de nuvem) é recusado na mesma
  resolução de DNS usada para conectar, o que fecha o DNS rebinding.
  `SAC_EVIDENCIAS_PERMITIR_REDE_PRIVADA=true` existe só para o laboratório,
  onde o Chatwoot responde em 127.0.0.1.
- **Antivírus obrigatório.** Ligado sem `SAC_EVIDENCIAS_CLAMAV_HOST`, o worker
  não sobe. Scanner fora do ar ou resposta estranha é falha (volta à fila),
  nunca limpo.
- **Desfechos.** `limpa`; `rejeitada` com motivo (`grande_demais`,
  `formato_invalido`, `dimensoes_invalidas`, `malicioso`, `origem_recusada`,
  `url_expirada`, `limite_por_mensagem`, `indisponivel`, `conexao_indisponivel`).
  Falha de rede, scanner ou Storage volta à fila com espera de 1, 2, 4, 8 min
  (até 1 h), em até 5 tentativas; depois `rejeitada/indisponivel`.
- **Queda no meio.** A lease vence e outro worker retoma; a gravação vai para o
  mesmo caminho, então não duplica objeto. O worker antigo perde a posse pelo
  fencing.
- **Exclusão.** O atendente com `organization:manage` exclui pela API. O
  fencing avança (um worker em curso não grava), a cópia entra em
  `sac_objetos_a_remover` e o worker a apaga do Storage. Conversa ou
  organização removida leva as evidências em cascata, e um gatilho põe as
  cópias na mesma fila. A fila nunca apaga a cópia de uma evidência que ainda
  vale ou ainda pode gravar.
- **Logs.** `sac.evidencia.*` com organização, evidência, desfecho, motivo e
  tentativa. Nunca URL, bytes nem hash. Erro inesperado registra só nome e
  código, porque a mensagem de um erro de rede pode trazer a URL assinada.
- **Trilha.** `sac.evidence_deleted` (quem excluiu) e `sac.evidence_blocked`
  (antivírus), com ids e SHA-256.

## 3. Operar

Variáveis (nomes em `.env.example`): `SAC_EVIDENCIAS_WORKER_ENABLED`,
`SAC_EVIDENCIAS_CLAMAV_HOST`, `SAC_EVIDENCIAS_CLAMAV_PORT`,
`SAC_EVIDENCIAS_ORIGENS_EXTRAS`, `SAC_EVIDENCIAS_PERMITIR_REDE_PRIVADA`,
`SAC_EVIDENCIAS_TIMEOUT_MS`, `SAC_EVIDENCIAS_LEASE_SECONDS`,
`SAC_EVIDENCIAS_BATCH`, `SAC_EVIDENCIAS_POLL_MS`, `SAC_EVIDENCIAS_IDLE_MAX_MS`.

- **ClamAV local:** `docker run -d --name clamav -p 127.0.0.1:3310:3310 clamav/clamav:1.4.3`
  (a primeira subida baixa as assinaturas; leva minutos). Depois
  `SAC_EVIDENCIAS_CLAMAV_HOST=127.0.0.1`.
- **Bucket:** `npm run storage:status -- --url https://<ref>.supabase.co` mostra
  `produto-imagens` e `sac-evidencias`; `storage:aplicar … --confirmar` cria o
  que falta. Autorização separada por ambiente.
- **Desligar:** `SAC_EVIDENCIAS_WORKER_ENABLED=false`. As fotos ficam em
  quarentena ("em verificação"); nada se perde, mas a URL de origem do
  Chatwoot pode expirar e virar `url_expirada` ao religar.
- **Chatwoot com S3:** o `data_url` redireciona para o bucket do Chatwoot;
  ponha a origem dele em `SAC_EVIDENCIAS_ORIGENS_EXTRAS` (só a origem, sem
  caminho).
- O worker ainda não está no pacote de workers do notebook (MSG-020C): roda com
  `npm run worker:evidencias`.

## 4. Decisões para a proprietária

1. **Quem vê:** qualquer membro com `organization:access` (quem atende). "Só
   o ator do caso" foi lido como a organização do caso; restringir a quem
   assumiu o atendimento é uma mudança pequena, se preferir.
2. **Quem exclui:** só `organization:manage`. O botão aparece para todos e o
   servidor recusa com a explicação.
3. **Limites:** 3 fotos por mensagem, 5 MiB, 8192 px, 40 MP, cópia de até
   2048 px, URL de 60 s, 5 tentativas. Confirmar ou ajustar.
4. **MSG-021:** retenção das evidências e da cópia; inclusão na exportação e
   na eliminação por titular.

## 5. Implantação da migration 105

Escrita em 16/11 como 95 e rebaseada em 03/12 sobre a 104 (ordem 108 do
ledger), com ledger e catálogo regenerados. Ela não depende de nada das 95–104;
o gatilho só exige que o worker da inbox (MSG-006) continue marcando os eventos
como `processed`, o que o fluxo do bot (97–100) mantém.

| Banco \ App | App anterior | App deste PR |
|---|---|---|
| **Sem a 105** | funciona | O painel "Fotos" não aparece (a leitura falha e o painel some sem fotos); o webhook guarda os anexos no payload e nada os consome. O resto funciona |
| **Com a 105** | funciona: o webhook antigo descarta os anexos, então nada é registrado | funciona |

Ordem, cada passo com autorização explícita:

1. **Conferir o alvo, só leitura:** `npm run db:remoto:status`.
2. **Aplicar a 105** (`npm run db:remoto:aplicar`). Impacto: duas tabelas
   novas, um gatilho em `inbox_eventos_chatwoot` (só `after update of status`)
   e um em `sac_evidencias`, oito funções e duas linhas no catálogo de
   auditoria. Nenhuma linha existente muda; `lock_timeout = 5s` (o gatilho
   pede uma trava breve em `inbox_eventos_chatwoot`).
3. **Bucket** `sac-evidencias` pelo script de storage.
4. **Validar, só leitura:**

   ```sql
   select has_table_privilege('service_role', 'public.sac_evidencias', 'select');  -- false
   select tgname from pg_trigger where tgrelid = 'public.inbox_eventos_chatwoot'::regclass and tgname = 'tg_sac_evidencias_do_evento';
   ```

5. **Merge** (autorização separada).

### Rollback

- **App/worker:** desligar o worker; se preciso, reimplantar o app anterior.
- **Banco:** forward-only. Para parar de registrar fotos sem migration:
  `alter table public.inbox_eventos_chatwoot disable trigger tg_sac_evidencias_do_evento;`.
  Preservar evidências e a fila de remoção; não apagar a fila (é o que garante
  que a cópia sai do Storage).

## 6. Verificação

```bash
npx vitest run src/services/sac/evidencias src/app/api/sac/evidencias src/components/mensageria/PainelDasFotos.test.tsx src/services/chatwoot/anexosDoWebhook.test.ts
```

```bash
npm run test:db
```

```bash
npm run test:chatwoot
```

```bash
npm run test:clamav
```
