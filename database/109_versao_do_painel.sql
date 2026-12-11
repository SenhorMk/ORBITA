-- Versão por organização dos dados que GET /api/dashboard devolve (plano de
-- otimização do banco, T06). O painel relê a rota a cada 30 s; com a versão a
-- rota responde 304 sem reler pedidos, produtos, clientes e categorias quando
-- nada mudou. A versão é só um contador: não carrega dado nenhum.
--
-- Gatilhos por comando (não por linha), com tabelas de transição: uma
-- sincronização que grava mil produtos sobe a versão uma vez por organização.
create table public.versoes_do_painel (
  organizacao_id uuid primary key references public.organizacoes(id) on delete cascade,
  versao bigint not null default 1 check (versao > 0),
  atualizado_em timestamptz not null default now()
);
alter table public.versoes_do_painel enable row level security;
revoke all on table public.versoes_do_painel from public, anon, authenticated;
grant select on table public.versoes_do_painel to service_role;

create function public.subir_versao_do_painel()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    insert into public.versoes_do_painel as v (organizacao_id)
      select distinct organizacao_id from antigos where organizacao_id is not null
      on conflict (organizacao_id) do update set versao = v.versao + 1, atualizado_em = now();
  elsif tg_op = 'UPDATE' then
    insert into public.versoes_do_painel as v (organizacao_id)
      select organizacao_id from novos where organizacao_id is not null
      union
      select organizacao_id from antigos where organizacao_id is not null
      on conflict (organizacao_id) do update set versao = v.versao + 1, atualizado_em = now();
  else
    insert into public.versoes_do_painel as v (organizacao_id)
      select distinct organizacao_id from novos where organizacao_id is not null
      on conflict (organizacao_id) do update set versao = v.versao + 1, atualizado_em = now();
  end if;
  return null;
end;
$$;
revoke all on function public.subir_versao_do_painel() from public, anon, authenticated, service_role;

do $$
declare
  tabela text;
begin
  foreach tabela in array array['pedidos', 'produtos', 'clientes', 'categorias', 'documentos_fiscais'] loop
    execute format('create trigger versao_do_painel_ins after insert on public.%I referencing new table as novos '
      'for each statement execute function public.subir_versao_do_painel()', tabela);
    execute format('create trigger versao_do_painel_upd after update on public.%I referencing old table as antigos new table as novos '
      'for each statement execute function public.subir_versao_do_painel()', tabela);
    execute format('create trigger versao_do_painel_del after delete on public.%I referencing old table as antigos '
      'for each statement execute function public.subir_versao_do_painel()', tabela);
  end loop;
end;
$$;

-- Leitura da versão pela rota (service_role). Organização sem linha ainda: 0.
create function public.versao_do_painel(p_org uuid)
returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce((select versao from public.versoes_do_painel where organizacao_id = p_org), 0)
$$;
revoke all on function public.versao_do_painel(uuid) from public, anon, authenticated, service_role;
grant execute on function public.versao_do_painel(uuid) to service_role;
