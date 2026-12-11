-- Edição de remessa confirmada: estoque pela diferença, histórico e recebimento.
begin;
set local request.jwt.claim.role='service_role';
select plan(25);
insert into auth.users(id,email) values ('a1070000-0000-4000-8000-000000000001','consignacao107@orbita.test');
insert into public.organizacoes(id,nome,slug,status) values
 ('b1070000-0000-4000-8000-000000000001','A107','a107','active'),
 ('b1070000-0000-4000-8000-000000000002','B107','b107','active');
insert into public.membros_organizacao(organizacao_id,user_id,papel)
 values ('b1070000-0000-4000-8000-000000000001','a1070000-0000-4000-8000-000000000001','owner');
insert into public.clientes(id,organizacao_id,user_id,bling_id,nome)
 values ('d1070000-0000-4000-8000-000000000001','b1070000-0000-4000-8000-000000000001','a1070000-0000-4000-8000-000000000001','1071','Loja');
insert into public.produtos(id,user_id,organizacao_id,bling_id,nome,preco,estoque,situacao) values
 ('c1070000-0000-4000-8000-000000000001','a1070000-0000-4000-8000-000000000001','b1070000-0000-4000-8000-000000000001','901','Produto: A',20,10,'ativo'),
 ('c1070000-0000-4000-8000-000000000002','a1070000-0000-4000-8000-000000000001','b1070000-0000-4000-8000-000000000001','902','Produto B',20,10,'ativo');
create function pg_temp.op(operacao text, consignacao uuid default null, dados jsonb default '{}',
 org uuid default 'b1070000-0000-4000-8000-000000000001') returns jsonb language sql as $$
 select public.consignacao_operar(org,'a1070000-0000-4000-8000-000000000001',operacao,consignacao,
   jsonb_build_object('chave',gen_random_uuid(),'lancamentoId',777)||dados||'{"protocolo":"2","depositoId":5}')
$$;
create function pg_temp.pedido(q int, revisao int default 0, produto uuid default 'c1070000-0000-4000-8000-000000000001')
 returns jsonb language sql as $$ select jsonb_build_object('revisao',revisao,'clienteId','d1070000-0000-4000-8000-000000000001',
 'observacao','Corrigido','itens',jsonb_build_array(jsonb_build_object('produtoId',produto,'quantidade',q,'precoUnitario',15))) $$;
create temp table r as select (pg_temp.op('criar',null,pg_temp.pedido(6))->>'id')::uuid id;
create temp table item as select id from public.consignacao_itens where consignacao_id=(select id from r);
create function pg_temp.confirmar() returns void language plpgsql as $$
declare x record; t jsonb;
begin
 for x in
  select id item_id,null::uuid evento_id from public.consignacao_itens where consignacao_id=(select id from r) and bling_saida in ('pendente','falhou') and quantidade_enviada>0
  union all
  select (i->>'itemId')::uuid,e.id from public.consignacao_eventos e cross join jsonb_array_elements(e.itens) i
   where e.consignacao_id=(select id from r) and e.tipo in ('devolucao','edicao') and i->>'bling' in ('pendente','falhou')
 loop
  t := pg_temp.op('reivindicar_bling',(select id from r),jsonb_build_object('itemId',x.item_id,'eventoId',x.evento_id));
  perform pg_temp.op('registrar_bling',(select id from r),jsonb_build_object('itemId',x.item_id,'eventoId',x.evento_id,'tentativa',t->>'tentativa','estado','lancado'));
 end loop;
end $$;
select pg_temp.confirmar();
select ok(not has_function_privilege('service_role','public.consignacao_operar_base_107(uuid,uuid,text,uuid,jsonb)','EXECUTE'),'o corpo anterior não contorna o bloqueio');
select lives_ok($$select pg_temp.op('editar',(select id from r),pg_temp.pedido(4))$$,'edita remessa confirmada sem pagamento');
select is((select estoque from public.produtos where bling_id='901'),6,'reduzir seis para quatro devolve duas peças');
select is((select revisao from public.consignacoes where id=(select id from r)),1,'revisão avança');
select is((select count(*) from public.titulos_financeiros where consignacao_id=(select id from r)),0::bigint,'edição não cria financeiro');
select is((select detalhes->'antes'->'itens'->0->>'quantidade_enviada' from public.consignacao_eventos where tipo='edicao'),'6','histórico conserva composição anterior');
select throws_ok($$select pg_temp.op('pagamento',(select id from r),'{"valor":1}')$$,'P0001',null,'ajuste não confirmado impede pagamento');
select pg_temp.confirmar();
select throws_ok($$select pg_temp.op('editar',(select id from r),pg_temp.pedido(3))$$,'P0001',null,'revisão antiga não sobrescreve edição');
select throws_ok($$select pg_temp.op('editar',(select id from r),pg_temp.pedido(30,1))$$,'23514',null,'estoque insuficiente recusa toda edição');
select is((select quantidade_enviada from public.consignacao_itens where id=(select id from item)),4,'recusa preserva composição');
select throws_ok($$select pg_temp.op('editar',(select id from r),pg_temp.pedido(3,1),'b1070000-0000-4000-8000-000000000002')$$,'P0002',null,'outra organização não edita');
create temp table aumento as select pg_temp.op('editar',(select id from r),pg_temp.pedido(5,1)) dados;
select is((select dados->'itens'->0->>'quantidade' from aumento),'1','aumento gera só a diferença');
select is((select i->>'operacao' from public.consignacao_eventos e cross join jsonb_array_elements(e.itens) i where e.id=(select (dados->'itens'->0->>'eventoId')::uuid from aumento)),'S','aumento produz saída');
select throws_ok($$select pg_temp.op('editar',(select id from r),pg_temp.pedido(3,2))$$,'P0001',null,'ajuste pendente impede nova quantidade');
select pg_temp.confirmar();
create temp table reducao as select pg_temp.op('editar',(select id from r),pg_temp.pedido(3,2)) dados;
select is((select dados->'itens'->0->>'operacao' from reducao),'E','redução produz entrada');
select is((select i->>'depositoId' from public.consignacao_eventos e cross join jsonb_array_elements(e.itens) i where e.id=(select (dados->'itens'->0->>'eventoId')::uuid from reducao)),'5','ajuste conserva depósito original');
select pg_temp.confirmar();
select lives_ok($$select pg_temp.op('editar',(select id from r),pg_temp.pedido(2,3,'c1070000-0000-4000-8000-000000000002'))$$,'remove produto e adiciona outro');
select is((select estoque from public.produtos where bling_id='901'),10,'remoção restitui estoque');
select is((select quantidade_enviada from public.consignacao_itens where id=(select id from item)),0,'remoção preserva vínculo histórico');
select pg_temp.confirmar();
select pg_temp.op('conferencia',(select id from r),jsonb_build_object('itens',jsonb_build_array(jsonb_build_object('itemId',(select id from public.consignacao_itens where produto_id='c1070000-0000-4000-8000-000000000002'),'quantidade',0))));
select throws_ok($$select pg_temp.op('editar',(select id from r),pg_temp.pedido(1,5,'c1070000-0000-4000-8000-000000000002'))$$,'P0001',null,'não remove mercadoria já vendida');
select lives_ok($$select pg_temp.op('editar',(select id from r),pg_temp.pedido(2,5,'c1070000-0000-4000-8000-000000000002'))$$,'salva preço e metadados antes de receber');
select pg_temp.op('pagamento',(select id from r),'{"valor":1}');
select throws_ok($$select pg_temp.op('editar',(select id from r),pg_temp.pedido(2,7,'c1070000-0000-4000-8000-000000000002'))$$,'P0001',null,'pagamento parcial trava edição');
select is((select valor from public.titulos_financeiros where consignacao_id=(select id from r)),1::numeric,'pagamento preservado');
select ok(not has_function_privilege('authenticated','public.consignacao_operar(uuid,uuid,text,uuid,jsonb)','EXECUTE'),'RPC não é exposta ao navegador');
select throws_ok($$select public.consignacao_operar('b1070000-0000-4000-8000-000000000001','a1070000-0000-4000-8000-000000000001','criar',null,pg_temp.pedido(1))$$,'P0001',null,'servidor antigo não escreve durante atualização');
select * from finish();
rollback;
