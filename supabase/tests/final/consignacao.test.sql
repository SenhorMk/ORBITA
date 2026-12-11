-- consignacao.test.sql — migration 105, contra o schema canônico completo.
--
-- A remessa baixa o estoque sem tocar o financeiro; só o pagamento cria título
-- (já pago). Conferência deriva o vendido do que sobrou na loja; devolução
-- devolve estoque; encerrar exige loja vazia e nada vendido a receber.
begin;
set local request.jwt.claim.role='service_role';
select plan(33);

insert into auth.users(id,email) values
 ('a1050000-0000-4000-8000-000000000001','dono105@orbita.test'),
 ('a1050000-0000-4000-8000-000000000002','outro105@orbita.test');
insert into public.organizacoes(id,nome,slug,status) values
 ('b1050000-0000-4000-8000-000000000001','A105','a105','active'),
 ('b1050000-0000-4000-8000-000000000002','B105','b105','active');
insert into public.membros_organizacao(organizacao_id,user_id,papel) values
 ('b1050000-0000-4000-8000-000000000001','a1050000-0000-4000-8000-000000000001','owner'),
 ('b1050000-0000-4000-8000-000000000002','a1050000-0000-4000-8000-000000000002','owner');
insert into public.clientes(id,organizacao_id,user_id,bling_id,nome) values
 ('d1050000-0000-4000-8000-000000000001','b1050000-0000-4000-8000-000000000001','a1050000-0000-4000-8000-000000000001','1051','Loja Parceira'),
 ('d1050000-0000-4000-8000-000000000002','b1050000-0000-4000-8000-000000000002','a1050000-0000-4000-8000-000000000002','1052','Loja de Outra Org');
insert into public.produtos(id,user_id,organizacao_id,bling_id,nome,preco,estoque,situacao) values
 ('c1050000-0000-4000-8000-000000000001','a1050000-0000-4000-8000-000000000001','b1050000-0000-4000-8000-000000000001','901','Rapé A',20,10,'ativo'),
 ('c1050000-0000-4000-8000-000000000002','a1050000-0000-4000-8000-000000000001','b1050000-0000-4000-8000-000000000001','902','Kuripe',50,3,'ativo');

create function pg_temp.op(operacao text, consignacao uuid default null, dados jsonb default '{}'::jsonb,
 org uuid default 'b1050000-0000-4000-8000-000000000001')
returns jsonb language sql as $$
  select public.consignacao_operar(org,'a1050000-0000-4000-8000-000000000001',operacao,consignacao,
    jsonb_build_object('chave',gen_random_uuid(),'lancamentoId',777)||dados||'{"protocolo":"2","depositoId":5}')
$$;
create function pg_temp.remessa() returns jsonb language sql as $$
  select jsonb_build_object('clienteId','d1050000-0000-4000-8000-000000000001','itens',jsonb_build_array(
    jsonb_build_object('produtoId','c1050000-0000-4000-8000-000000000001','quantidade',6,'precoUnitario',12),
    jsonb_build_object('produtoId','c1050000-0000-4000-8000-000000000002','quantidade',2,'precoUnitario',30)))
$$;

-- 1-6. Segurança do catálogo.
select ok((select relrowsecurity from pg_class where oid='public.consignacoes'::regclass),'RLS nas remessas');
select ok((select relrowsecurity from pg_class where oid='public.consignacao_itens'::regclass),'RLS nos itens');
select ok((select relrowsecurity from pg_class where oid='public.consignacao_eventos'::regclass),'RLS nos eventos');
select ok(not has_table_privilege('authenticated','public.consignacoes','SELECT'),'navegador não lê remessas direto');
select ok(not has_function_privilege('authenticated','public.consignacao_operar(uuid,uuid,text,uuid,jsonb)','EXECUTE'),'navegador não executa a RPC');
select ok(has_function_privilege('service_role','public.consignacao_operar(uuid,uuid,text,uuid,jsonb)','EXECUTE'),'servidor executa a RPC');

-- 7-8. Escopo.
select throws_ok($$select pg_temp.op('criar',null,jsonb_set(pg_temp.remessa(),'{clienteId}','"d1050000-0000-4000-8000-000000000002"'))$$,
  'P0002',null,'cliente de outra organização é recusado');
select throws_ok($$select pg_temp.op('criar',null,pg_temp.remessa(),'b1050000-0000-4000-8000-000000000002')$$,
  'P0002',null,'produto de outra organização é recusado');

-- 9. Estoque insuficiente não deixa nada para trás.
select throws_ok($$select pg_temp.op('criar',null,jsonb_set(pg_temp.remessa(),'{itens,1,quantidade}','5'))$$,
  '23514',null,'estoque insuficiente recusa a remessa inteira');
select is((select estoque from public.produtos where id='c1050000-0000-4000-8000-000000000001'),10,'a falha não baixou o primeiro item');

-- 11-15. Remessa: estoque sai, financeiro não.
create temp table r as select pg_temp.op('criar',null,pg_temp.remessa()) dados;
select is((select (dados->>'numero')::int from r),1,'primeira remessa da organização é a nº 1');
select is((select estoque from public.produtos where id='c1050000-0000-4000-8000-000000000001'),4,'estoque do rapé baixou 6');
select is((select estoque from public.produtos where id='c1050000-0000-4000-8000-000000000002'),1,'estoque do kuripe baixou 2');
select is((select count(*) from public.titulos_financeiros where consignacao_id=(select (dados->>'id')::uuid from r)),0::bigint,
  'remessa não cria título');
select is((select count(*) from public.movimentacao_estoque where origem='CONSIGNACAO_REMESSA'
  and produto_id in ('c1050000-0000-4000-8000-000000000001','c1050000-0000-4000-8000-000000000002')),2::bigint,'saída registrada por item');

create temp table ids as select
  (select (dados->>'id')::uuid from r) remessa,
  (select id from public.consignacao_itens where produto_id='c1050000-0000-4000-8000-000000000001') rape,
  (select id from public.consignacao_itens where produto_id='c1050000-0000-4000-8000-000000000002') kuripe;

-- 16-19. Pagamento por valor: título pago, limitado ao que está em aberto (6×12 + 2×30 = 132).
-- O provedor confirmou as saídas antes de a remessa poder receber pagamentos.
do $$ declare i record; t jsonb; begin
 for i in select id from public.consignacao_itens where consignacao_id=(select remessa from ids) loop
  t:=pg_temp.op('reivindicar_bling',(select remessa from ids),jsonb_build_object('itemId',i.id));
  perform pg_temp.op('registrar_bling',(select remessa from ids),jsonb_build_object('itemId',i.id,'tentativa',t->>'tentativa','estado','lancado'));
 end loop;
end $$;
select lives_ok($$select pg_temp.op('pagamento',(select remessa from ids),'{"valor":50,"data":"2026-12-01"}')$$,'pagamento parcial');
select is((select situacao||':'||valor||':'||data_pagamento from public.titulos_financeiros
  where consignacao_id=(select remessa from ids)),'pago:50.00:2026-12-01','título já nasce pago na data do dinheiro');
select throws_ok($$select pg_temp.op('pagamento',(select remessa from ids),'{"valor":83}')$$,'22023',null,
  'pagamento acima do que está em aberto é recusado');
select throws_ok($$select pg_temp.op('pagamento',(select remessa from ids),'{"valor":0}')$$,'22023',null,'valor zero é recusado');

-- 20-22. Conferência: sobraram 2 rapés e 2 kuripes → vendidos 4 rapés.
select lives_ok($$select pg_temp.op('conferencia',(select remessa from ids),jsonb_build_object('itens',jsonb_build_array(
  jsonb_build_object('itemId',(select rape from ids),'quantidade',2),
  jsonb_build_object('itemId',(select kuripe from ids),'quantidade',2))))$$,'conferência registrada');
select is((select quantidade_vendida from public.consignacao_itens where id=(select rape from ids)),4,'vendido = enviado − na loja');
select throws_ok($$select pg_temp.op('conferencia',(select remessa from ids),jsonb_build_object('itens',jsonb_build_array(
  jsonb_build_object('itemId',(select rape from ids),'quantidade',7))))$$,'22023',null,'na loja não passa do enviado');

-- 23-26. Devolução: volta ao estoque, não passa do que está na loja.
select lives_ok($$select pg_temp.op('devolucao',(select remessa from ids),jsonb_build_object('itens',jsonb_build_array(
  jsonb_build_object('itemId',(select kuripe from ids),'quantidade',2),
  jsonb_build_object('itemId',(select rape from ids),'quantidade',2))))$$,'devolução registrada');
select is((select estoque from public.produtos where id='c1050000-0000-4000-8000-000000000002'),3,'kuripe voltou ao estoque');
select throws_ok($$select pg_temp.op('devolucao',(select remessa from ids),jsonb_build_object('itens',jsonb_build_array(
  jsonb_build_object('itemId',(select rape from ids),'quantidade',1))))$$,'P0001',null,'devolução anterior não confirmada impede nova devolução');
select is((select bling_saida from public.consignacao_itens where id=(select rape from ids)),'lancado','saída no Bling registrada');

-- Lançamento indeterminado: uma afirmação manual não pode confirmá-lo.
-- Simula uma nova tentativa cujo retorno não chegou ao registro local.
update public.consignacao_itens set bling_saida='pendente' where id=(select kuripe from ids);
select lives_ok($$select pg_temp.op('registrar_bling',(select remessa from ids),
  jsonb_build_object('itemId',(select kuripe from ids),'estado','indeterminado', 'tentativa',
    pg_temp.op('reivindicar_bling',(select remessa from ids),jsonb_build_object('itemId',(select kuripe from ids)))->>'tentativa'))$$,'resposta perdida fica indeterminada');
select throws_ok($$select pg_temp.op('registrar_bling',(select remessa from ids),
  jsonb_build_object('itemId',(select kuripe from ids),'estado','lancado'))$$,'P0001',null,
  'indeterminado não é sobrescrito por um reenvio');
-- Simula o fim do orçamento do HTTP antes de a pessoa reconciliar.
update public.consignacao_itens set bling_tentativa_em=now()-interval '3 minutes' where id=(select kuripe from ids);
select throws_ok($$select pg_temp.op('registrar_bling',(select remessa from ids),
  jsonb_build_object('itemId',(select kuripe from ids),'estado','lancado','conferido',true))$$,'P0001',null,'afirmação manual não confirma estoque');
-- Uma resposta válida do provedor, ligada à tentativa, permite concluir.
select pg_temp.op('registrar_bling',(select remessa from ids),jsonb_build_object('itemId',(select kuripe from ids),'estado','lancado',
 'tentativa',(select bling_tentativa from public.consignacao_itens where id=(select kuripe from ids))));
do $$ declare e record; x jsonb; t jsonb; begin
 for e in select id,itens from public.consignacao_eventos where consignacao_id=(select remessa from ids) and tipo='devolucao' loop
  for x in select value from jsonb_array_elements(e.itens) loop
   t:=pg_temp.op('reivindicar_bling',(select remessa from ids),jsonb_build_object('itemId',x->>'itemId','eventoId',e.id));
   perform pg_temp.op('registrar_bling',(select remessa from ids),jsonb_build_object('itemId',x->>'itemId','eventoId',e.id,'tentativa',t->>'tentativa','estado','lancado'));
  end loop;
 end loop;
end $$;

-- 27-30. Encerrar com loja vazia e nada vendido a receber (4×12 = 48 vendidos, 50 pagos).
select lives_ok($$select pg_temp.op('encerrar',(select remessa from ids))$$,'encerra com loja vazia e pago');
select is((select situacao from public.consignacoes where id=(select remessa from ids)),'encerrada','remessa encerrada');
select throws_ok($$select pg_temp.op('pagamento',(select remessa from ids),'{"valor":1}')$$,'22023',null,
  'remessa encerrada não aceita pagamento');
select is((select count(*) from public.consignacao_eventos where consignacao_id=(select remessa from ids)),4::bigint,
  'histórico: pagamento, conferência, devolução e encerramento; as recusas não deixam rastro');

select * from finish();
rollback;
