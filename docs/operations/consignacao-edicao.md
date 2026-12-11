# Consignações: edição e confirmação do Bling

## Comportamento após a migração 108

Uma remessa aberta permite corrigir loja, prazo, observação, produtos, quantidades e preços até o primeiro pagamento, inclusive parcial. A UI e a RPC verificam a regra sob o mesmo lock. A revisão impede sobrescrever uma edição concorrente. Sem alteração, Salvar informa “Nenhuma alteração para salvar.” sem chamar a API. Erros recebem foco no formulário.

Quantidades são ajustadas pela diferença, preservando histórico e depósito original. O Bling permite editar preço, custo e observações de um lançamento, mas não sua quantidade, depósito ou operação. Alterações quantitativas usam novos lançamentos relativos E/S, sem substituir o saldo geral.

Fontes oficiais: [referência API v3](https://developer.bling.com.br/referencia) e [restrições de edição de estoque](https://ajuda.bling.com.br/hc/pt-br/articles/35308144234775-Bloqueio-da-edi%C3%A7%C3%A3o-e-exclus%C3%A3o-de-lan%C3%A7amentos-de-estoque-no-Bling).

Cada envio recebe um token antes do HTTP. Só uma resposta 201 com data.id inteiro positivo confirma um novo movimento. O ID é persistido. Corpo inválido, timeout ou perda do registro bloqueia a integração; não há repetição automática de resultado incerto. O corpo tem limite de 64 KB e prazo de cinco segundos com cancelamento.

O lote para na primeira falha. A API retorna 409, a tela mostra “Erro: não concluída” e a remessa fica em “Com erro”, fora dos totais confirmados. Recebimento, conferência, devolução e encerramento são bloqueados também no banco enquanto houver pendência. Não existem botões “entrou/não entrou” nem confirmação manual de depósito.

Metadados e preços podem ser salvos localmente numa remessa bloqueada, antes de pagamento; a resposta distingue dadosSalvos de integração concluída. Quantidades incertas continuam protegidas. Reenvio só ocorre quando nenhum movimento estiver indeterminado. Não usar saldos para afirmar que um movimento específico foi recebido.

A chave UUID de criação e o hash da requisição impedem duplicação por repetição da mesma tentativa. Uma resposta perdida conserva a chave. Após erro conhecido, fechar e abrir Nova consignação inicia uma nova criação; a remessa anterior continua visível com erro.

## Banco e implantação

Base: main b80d626 (PR #208), com a migração 107 já aplicada em Orbita_Staging. A correção usa database/108_consignacao_falha_fechada.sql, ordem 111 do ledger, após 107. A 108 ainda exige autorização remota própria.

Alvo proposto: Orbita_Staging, projeto etqjqeqqbjrzyyxodntv. A migração adiciona duas colunas em consignacoes, uma em consignacao_itens, um índice único parcial e uma função auxiliar; substitui a RPC por wrapper e torna a base 107 privada. Não altera linhas existentes, estoque, recebimentos ou os cinco estados indeterminados. ALTER TABLE usa locks exclusivos breves; o índice bloqueia escritas durante sua construção. Medir volume antes da janela.

Antes de aplicar: suspender operações de consignação e drenar executores antigos. Apresentar o SQL completo, alvo, validação e rollback ao usuário conforme AGENTS.md. Aplicar somente após aprovação explícita. Publicar aplicação e banco como uma entrega; validar a versão ativa antes de reabrir. Servidores antigos deixam de criar por falta de chave e de registrar sucesso por falta do ID, sem produzir confirmação falsa.

Validação somente leitura:

```sql
select table_name,column_name from information_schema.columns
where table_schema='public' and (table_name,column_name) in
 (('consignacoes','chave_criacao'),('consignacoes','requisicao_criacao_sha256'),
  ('consignacao_itens','bling_lancamento_id'));
-- três colunas
select has_function_privilege('service_role',
 'public.consignacao_operar(uuid,uuid,text,uuid,jsonb)','EXECUTE') rpc,
 has_function_privilege('service_role',
 'public.consignacao_operar_base_107(uuid,uuid,text,uuid,jsonb)','EXECUTE') base;
-- true, false
select bling_saida,count(*),sum(quantidade_enviada) from public.consignacao_itens group by bling_saida;
select count(*) remessas from public.consignacoes;
-- comparar com preflight, sem mudar estados existentes
```

Rollback: suspender as rotas e executar correção forward-only. Preservar chaves, IDs, tokens, depósito e histórico. Não reativar o escritor anterior, os controles manuais nem expor as funções base.

Os cinco lançamentos legados sem evidência continuam bloqueados. Não houve reenvio real ao Bling nesta correção. A causa original do aviso não foi comprovada; nomes com dois-pontos não são enviados no payload de estoque.

## Evidência da correção

- PostgreSQL 17 local descartável: 111 migrações, 23 arquivos pgTAP e 983 verificações aprovadas.
- Concorrência real aprovada: pagamento versus edição, reserva exclusiva, depósito original e criação idempotente.
- Contratos HTTP aprovados para 201 com ID, corpo sem ID e resposta interminável cancelada sem segundo POST.
- Validações gerais e revisão final registradas no PR antes do merge.
- Docker indisponível por WSL; nenhuma configuração de serviço do Windows foi alterada. Nenhum SQL remoto da 108 foi executado durante a validação local.
- Catálogo Supabase/Linux capturado no PR #211, run 48685605755, job 149647556379, após os 983 testes finais: 15455552fa3e2bd287f8f44df81af1649daacd4613775ed8d0e7a2ec884c749f. As contagens mudam apenas pelas três colunas, duas funções, duas constraints e um índice da 108.
