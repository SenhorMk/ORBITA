# Edição de consignações e transição do envio de estoque

## Comportamento

Uma remessa aberta permite corrigir loja, prazo, observação, produtos, quantidades e preços até o primeiro evento de pagamento, inclusive parcial. A UI e a RPC verificam a regra. Edição e pagamento disputam o mesmo lock da remessa. A revisão evita sobrescrever uma edição anterior.

Remover um produto preserva seu registro histórico com quantidade enviada zero. Conferência e devolução trabalham somente com os itens ativos. O estoque local muda pela diferença numa transação; a quantidade enviada não pode ficar abaixo do já vendido e devolvido.

Cada envio ao Bling recebe um token antes do HTTP. Uma segunda reserva não envia novamente; uma resposta de outra tentativa não pode atualizar o estado. Se o registro do resultado falhar, a tentativa permanece indeterminada. O depósito da primeira tentativa fica registrado e prevalece sobre alterações posteriores nos depósitos da conta.

Saídas antigas confirmadas sem depósito registrado exigem conferência explícita no Bling antes de alterar quantidades. O botão de confirmação só vincula o depósito quando a integração identifica exatamente um depósito ativo. Não usar a confirmação se a saída estiver em outro depósito.

Recusas novas registram categorias seguras (autorização, conexão, validação, recurso ausente ou limite), sem respostas brutas ou credenciais. A categoria de validação não identifica por si só o campo recusado; não atribuir a ocorrência original a caracteres no nome sem evidência.

## Dependências e entrega

- Base de implementação: main `7fe4acc`.
- Migração ordenada: `database/107_edicao_da_consignacao.sql`, após 106.
- Aplicação e banco devem ser liberados juntos. O usuário solicitou migração e merge após a validação local; executar no alvo apresentado e aprovado, sem expandir o escopo.
- O servidor novo adiciona `protocolo: '2'` nas RPCs. Após 107, requisições de servidores antigos são recusadas antes de criar novos efeitos locais.
- A migração converte pendências/recusas antigas em indeterminadas: o serviço anterior podia ter enviado um HTTP e perdido o registro do resultado. Confirmados permanecem confirmados.

## Plano obrigatório de rollout

1. Identificar e apresentar o projeto/alvo exato, o SQL 107, as consultas de validação abaixo e a estratégia de rollback. Obter aprovação explícita para a execução remota.
2. Bloquear temporariamente criação, operações e reenvios de consignações na entrada do serviço.
3. **Drenar ou encerrar todos os requests/executores da versão antiga, inclusive loops de reenvio já iniciados.** Um loop antigo pode ter lido até 100 itens e continuar enviando sem nova RPC antes de cada HTTP. Não confiar apenas no intervalo de dois minutos nem liberar reconciliação enquanto esses executores existirem.
4. Aplicar 107 e subir a aplicação com protocolo 2 enquanto o acesso continua bloqueado.
5. Validar o catálogo, privilégios e a versão ativa. Confirmar que nenhum processo antigo continua executando. Só então reabrir as rotas e a reconciliação manual.
6. Conferir no Bling cada pendência legada antes de marcar “entrou” ou “não entrou”. Reenviar somente os comprovadamente não lançados.

A aplicação de 107 executa ALTER TABLE com locks de catálogo e atualiza as linhas pendentes/recusadas existentes. O custo e a duração dependem do volume real; medir contagens antes da execução e aplicar em janela de manutenção. Não há exclusão de dados nem alteração de recebimentos.

## Validação após migração (somente leitura)

```sql
select has_function_privilege('service_role',
  'public.consignacao_operar(uuid,uuid,text,uuid,jsonb)', 'EXECUTE') as rpc_disponivel,
  has_function_privilege('service_role',
  'public.consignacao_operar_base_105(uuid,uuid,text,uuid,jsonb)', 'EXECUTE') as base_exposta;
-- esperado: true, false

select table_name, column_name from information_schema.columns
where table_schema='public' and (table_name,column_name) in
 (('consignacoes','revisao'),('consignacao_itens','bling_tentativa'),
  ('consignacao_itens','bling_tentativa_em'),('consignacao_itens','bling_deposito_id'),
  ('consignacao_itens','bling_falha'),('consignacao_eventos','detalhes'));
-- esperado: seis colunas

select bling_saida, count(*) from public.consignacao_itens group by bling_saida;
```

## Rollback

Suspender as rotas de consignação e preservar as tabelas, revisões, tokens, depósitos e históricos. **Não voltar a habilitar o escritor antigo nem devolver acesso à função base 105:** isso reintroduz risco de duplicação e contorna o bloqueio após pagamento. Aplicar uma correção forward-only e reconciliar pendências antes de reabrir. Nunca desfazer lançamentos por exclusão de histórico.

## Evidências locais

- Suíte Vitest: 4.422 testes aprovados, dois ignorados.
- PostgreSQL 17 descartável: cadeia completa de 110 migrações aplicada; 22 arquivos pgTAP finais, 966 verificações aprovadas, incluindo 64 específicas de consignação.
- Concorrência observada em `pg_stat_activity`: pagamento vence edição; edição reduz o teto antes do pagamento concorrente; somente uma tentativa recebe o direito de enviar; ajuste conserva o depósito original.
- Testes focados adicionais aprovados para recusa 403 com mensagem segura e resposta aceita cujo registro se perdeu; a tela mantém esta última como indeterminada.
- Build aprovado com as três variáveis Supabase sintéticas de `.github/workflows/quality.yml`.
- O Docker local não iniciou porque o WSL estava indisponível. Nenhuma configuração de serviço do Windows foi alterada. Os testes usaram PostgreSQL portátil/local, sem banco remoto.
- Fingerprint final capturado no laboratório Supabase/Linux canônico do PR #208 (run `48671702120`, job `149599158505`), após todos os pgTAP finais: `8a5c51767f6e2de86361001ad9ba234572a80d574ca585d41ca6c28e79eedb73`. O contrato foi atualizado a partir dessa evidência e deve passar em nova execução completa do CI.

Na validação local inicial não houve commit, publicação, reenvio real ao Bling ou execução de SQL remoto. O PR #208 foi publicado posteriormente a pedido do usuário. Nenhum reenvio real ao Bling faz parte desta liberação.

### Revisão Standards

Os dois achados iniciais (depósito não preservado e resposta do envio sem parser) foram corrigidos e revistos. Nenhum outro defeito concreto encontrado. O contrato de catálogo foi capturado no CI canônico, conforme a evidência acima.

### Revisão Spec

O envio de itens removidos na conferência foi corrigido e coberto por teste com cem ativos e um removido. O fencing de protocolo protege novas operações durante a transição. O cuidado residual de requests antigos já em execução está contemplado na exigência de drenagem antes da reconciliação no plano de rollout.
