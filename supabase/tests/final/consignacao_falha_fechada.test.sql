begin;
set local request.jwt.claim.role='service_role';
select plan(23);
insert into auth.users(id,email) values('a1080000-0000-4000-8000-000000000001','consignacao108@orbita.test');
insert into public.organizacoes(id,nome,slug,status) values
 ('b1080000-0000-4000-8000-000000000001','A108','a108','active'),
 ('b1080000-0000-4000-8000-000000000002','B108','b108','active');
insert into public.membros_organizacao(organizacao_id,user_id,papel) values
 ('b1080000-0000-4000-8000-000000000001','a1080000-0000-4000-8000-000000000001','owner');
insert into public.clientes(id,organizacao_id,user_id,bling_id,nome) values
 ('d1080000-0000-4000-8000-000000000001','b1080000-0000-4000-8000-000000000001','a1080000-0000-4000-8000-000000000001','1081','Loja');
insert into public.produtos(id,user_id,organizacao_id,bling_id,nome,preco,estoque,situacao) values
 ('c1080000-0000-4000-8000-000000000001','a1080000-0000-4000-8000-000000000001','b1080000-0000-4000-8000-000000000001','901','Produto',10,10,'ativo');
create function pg_temp.op(operacao text,remessa uuid default null,dados jsonb default '{}',org uuid default 'b1080000-0000-4000-8000-000000000001')
 returns jsonb language sql as $$ select public.consignacao_operar(org,'a1080000-0000-4000-8000-000000000001',operacao,remessa,dados||'{"protocolo":"2"}') $$;
create function pg_temp.pedido(q int default 4) returns jsonb language sql as $$
 select jsonb_build_object('chave','e1080000-0000-4000-8000-000000000001','clienteId','d1080000-0000-4000-8000-000000000001',
 'itens',jsonb_build_array(jsonb_build_object('produtoId','c1080000-0000-4000-8000-000000000001','quantidade',q,'precoUnitario',10))) $$;
create temp table r as select (pg_temp.op('criar',null,pg_temp.pedido())->>'id')::uuid id;
create temp table i as select id from public.consignacao_itens where consignacao_id=(select id from r);
select is((pg_temp.op('criar',null,pg_temp.pedido())->>'id')::uuid,(select id from r),'mesma tentativa retorna a mesma remessa');
select is((select estoque from public.produtos where bling_id='901'),6,'repetição não baixa estoque novamente');
select is((select count(*) from public.consignacoes),1::bigint,'repetição não cria outra remessa');
select throws_ok($$select pg_temp.op('criar',null,pg_temp.pedido(3))$$,'P0001',null,'mesma chave com corpo diferente é recusada');
select throws_ok($$select pg_temp.op('criar',null,pg_temp.pedido()-'chave')$$,'22023',null,'criação sem identidade da tentativa é recusada');
select throws_ok($$select pg_temp.op('pagamento',(select id from r),'{"valor":1}')$$,'P0001',null,'pendência impede pagamento');
select throws_ok($$select pg_temp.op('conferencia',(select id from r),'{"itens":[]}')$$,'P0001',null,'pendência impede conferência');
select throws_ok($$select pg_temp.op('devolucao',(select id from r),'{"itens":[]}')$$,'P0001',null,'pendência impede devolução');
select throws_ok($$select pg_temp.op('encerrar',(select id from r))$$,'P0001',null,'pendência impede encerramento');
select is(pg_temp.op('verificar_bling',(select id from r))->>'pendencias','1','estado informa pendência sem oferecer sucesso');
create temp table t as select pg_temp.op('reivindicar_bling',(select id from r),jsonb_build_object('itemId',(select id from i),'depositoId',5)) dados;
select throws_ok($$select pg_temp.op('registrar_bling',(select id from r),jsonb_build_object('itemId',(select id from i),'estado','lancado','tentativa',(select dados->>'tentativa' from t)))$$,'22023',null,'resposta sem ID do Bling não confirma');
select throws_ok($$select pg_temp.op('registrar_bling',(select id from r),jsonb_build_object('itemId',(select id from i),'estado','lancado','conferido',true,'lancamentoId',777))$$,'P0001',null,'usuário não decide se entrou');
select throws_ok($$select pg_temp.op('confirmar_deposito',(select id from r),jsonb_build_object('itemId',(select id from i),'depositoId',5))$$,'P0001',null,'usuário não inventa depósito');
select throws_ok($$select pg_temp.op('reivindicar_bling',(select id from r),jsonb_build_object('itemId',(select id from i),'depositoId',5))$$,'P0001',null,'escrita sem resposta impede novo envio');
select lives_ok($$select pg_temp.op('editar',(select id from r),(pg_temp.pedido()-'chave')||'{"revisao":0,"observacao":"Rascunho corrigido"}')$$,'salva metadados locais sem declarar integração concluída');
select is(pg_temp.op('verificar_bling',(select id from r))->>'indeterminados','1','salvar metadados não resolve estado remoto');
select throws_ok($$select pg_temp.op('editar',(select id from r),(pg_temp.pedido(3)-'chave')||'{"revisao":1}')$$,'P0001',null,'escrita desconhecida impede alterar quantidade');
select pg_temp.op('registrar_bling',(select id from r),jsonb_build_object('itemId',(select id from i),'tentativa',(select dados->>'tentativa' from t),'estado','falhou'));
create temp table t2 as select pg_temp.op('reivindicar_bling',(select id from r),jsonb_build_object('itemId',(select id from i),'depositoId',8)) dados;
select is((select dados->>'depositoId' from t2),'5','tentativa mantém depósito original');
select throws_ok($$select pg_temp.op('registrar_bling',(select id from r),jsonb_build_object('itemId',(select id from i),'tentativa',(select dados->>'tentativa' from t),'estado','lancado','lancamentoId',777))$$,'P0001',null,'resposta antiga não confirma tentativa nova');
select pg_temp.op('registrar_bling',(select id from r),jsonb_build_object('itemId',(select id from i),'tentativa',(select dados->>'tentativa' from t2),'estado','lancado','lancamentoId',888));
select is((select bling_lancamento_id from public.consignacao_itens where id=(select id from i)),888::bigint,'guarda o lançamento confirmado pelo provedor');
select lives_ok($$select pg_temp.op('pagamento',(select id from r),'{"valor":1}')$$,'só recebe após confirmação');
select throws_ok($$select pg_temp.op('verificar_bling',(select id from r),'{}','b1080000-0000-4000-8000-000000000002')$$,'P0002',null,'outra organização não consulta nem confirma');
select ok(not has_function_privilege('service_role','public.consignacao_operar_base_107(uuid,uuid,text,uuid,jsonb)','EXECUTE'),'função antiga não contorna bloqueio');
select * from finish();
rollback;
