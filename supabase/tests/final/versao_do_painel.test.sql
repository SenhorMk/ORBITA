begin;
set local request.jwt.claim.role='service_role';
select plan(9);
insert into auth.users(id,email) values('a1090000-0000-4000-8000-000000000001','painel109@orbita.test');
insert into public.organizacoes(id,nome,slug,status) values
 ('b1090000-0000-4000-8000-000000000001','A109','a109','active'),
 ('b1090000-0000-4000-8000-000000000002','B109','b109','active');

select is(public.versao_do_painel('b1090000-0000-4000-8000-000000000001'),0::bigint,'organização sem escrita começa na versão 0');

insert into public.produtos(id,user_id,organizacao_id,bling_id,nome,preco,estoque,situacao) values
 ('c1090000-0000-4000-8000-000000000001','a1090000-0000-4000-8000-000000000001','b1090000-0000-4000-8000-000000000001','1091','P1',10,1,'ativo'),
 ('c1090000-0000-4000-8000-000000000002','a1090000-0000-4000-8000-000000000001','b1090000-0000-4000-8000-000000000001','1092','P2',10,1,'ativo');
select is(public.versao_do_painel('b1090000-0000-4000-8000-000000000001'),1::bigint,'um insert de várias linhas sobe a versão uma vez');
select is(public.versao_do_painel('b1090000-0000-4000-8000-000000000002'),0::bigint,'outra organização não muda');

update public.produtos set estoque=2 where organizacao_id='b1090000-0000-4000-8000-000000000001';
select is(public.versao_do_painel('b1090000-0000-4000-8000-000000000001'),2::bigint,'update sobe a versão');

update public.produtos set estoque=3 where false;
select is(public.versao_do_painel('b1090000-0000-4000-8000-000000000001'),2::bigint,'comando sem linhas não sobe a versão');

insert into public.clientes(id,organizacao_id,user_id,bling_id,nome) values
 ('d1090000-0000-4000-8000-000000000001','b1090000-0000-4000-8000-000000000002','a1090000-0000-4000-8000-000000000001','1093','Loja');
select is(public.versao_do_painel('b1090000-0000-4000-8000-000000000002'),1::bigint,'clientes também contam');

delete from public.produtos where id='c1090000-0000-4000-8000-000000000002';
select is(public.versao_do_painel('b1090000-0000-4000-8000-000000000001'),3::bigint,'delete sobe a versão');

set local role authenticated;
select throws_ok($$select public.versao_do_painel('b1090000-0000-4000-8000-000000000001')$$,'42501',null,'authenticated não lê a versão');
select throws_ok($$select * from public.versoes_do_painel$$,'42501',null,'authenticated não lê a tabela');
reset role;

select * from finish();
rollback;
