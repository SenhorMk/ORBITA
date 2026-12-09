-- Configuração do assistente de atendimento por organização, editada no app.
-- Expand-only. Nenhuma organização é ativada por esta migração.
-- Papel do navegador não lê nada: o servidor chama as funções com service_role
-- depois de conferir a sessão; as funções conferem de novo o papel do ator.
set local lock_timeout = '5s';

create table public.assistente_configuracao (
  organizacao_id uuid primary key references public.organizacoes(id) on delete cascade,
  config jsonb not null check (jsonb_typeof(config) = 'object' and octet_length(config::text) <= 65536),
  versao bigint not null check (versao >= 1),
  atualizado_por uuid not null,
  atualizado_em timestamptz not null default clock_timestamp()
);

create table public.assistente_configuracao_historico (
  id bigint generated always as identity primary key,
  organizacao_id uuid not null references public.organizacoes(id) on delete cascade,
  versao bigint not null,
  config jsonb not null,
  ator_id uuid not null,
  alterado_em timestamptz not null default clock_timestamp(),
  unique (organizacao_id, versao)
);

-- Chave de API do modelo escolhido pelo cliente. Cifrada no servidor
-- (AES-256-GCM, formato iv:tag:dados) antes de chegar aqui; o banco nunca vê o texto.
create table public.assistente_chave_api (
  organizacao_id uuid primary key references public.organizacoes(id) on delete cascade,
  provedor text not null check (provedor in ('anthropic','google','groq')),
  chave_cifrada text not null check (chave_cifrada ~ '^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$'),
  final_da_chave text not null check (char_length(final_da_chave) = 4),
  situacao text not null default 'nao_testada' check (situacao in ('nao_testada','valida','recusada')),
  testada_em timestamptz,
  atualizado_por uuid not null,
  atualizado_em timestamptz not null default clock_timestamp()
);

alter table public.assistente_configuracao enable row level security;
alter table public.assistente_configuracao_historico enable row level security;
alter table public.assistente_chave_api enable row level security;
revoke all on public.assistente_configuracao, public.assistente_configuracao_historico,
  public.assistente_chave_api from public, anon, authenticated, service_role;

insert into public.catalogo_eventos_auditoria
  (nome,versao,produtor,severidade,ator_esperado,retention_dias,alerta_regra,descricao)
values
  ('assistant.config_changed',1,'sac','info','user',730,null,
   'Configuração do assistente de atendimento alterada no app (tom, permissões, conhecimento, canais).'),
  ('assistant.api_key_changed',1,'sac','warning','user',730,null,
   'Chave de API do assistente cadastrada, testada ou removida. Nunca registra a chave.')
on conflict (nome) do nothing;

-- Gestão exigida: dono ou administrador de organização ativa.
create function public.assistente_exigir_gestao(p_org uuid, p_ator uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  perform 1 from public.organizacoes o where o.id = p_org and o.status = 'active';
  if not found then raise exception 'Organização indisponível.' using errcode = '42501'; end if;
  perform 1 from public.membros_organizacao m
    where m.organizacao_id = p_org and m.user_id = p_ator and m.papel in ('owner','admin');
  if not found then raise exception 'Gestão exigida.' using errcode = '42501'; end if;
end $$;
revoke all on function public.assistente_exigir_gestao(uuid,uuid) from public, anon, authenticated, service_role;

create function public.ler_configuracao_assistente(p_org uuid, p_ator uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_config public.assistente_configuracao; v_chave public.assistente_chave_api;
begin
  perform public.assistente_exigir_gestao(p_org, p_ator);
  select * into v_config from public.assistente_configuracao where organizacao_id = p_org;
  select * into v_chave from public.assistente_chave_api where organizacao_id = p_org;
  return jsonb_build_object(
    'config', v_config.config,
    'versao', coalesce(v_config.versao, 0),
    'chave', case when v_chave.organizacao_id is null then null else jsonb_build_object(
      'provedor', v_chave.provedor, 'final', v_chave.final_da_chave,
      'situacao', v_chave.situacao, 'testadaEm', v_chave.testada_em) end);
end $$;
revoke all on function public.ler_configuracao_assistente(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.ler_configuracao_assistente(uuid,uuid) to service_role;

-- Concorrência otimista: grava só se a versão lida ainda for a atual.
create function public.salvar_configuracao_assistente(p_org uuid, p_ator uuid, p_config jsonb, p_versao bigint)
returns text language plpgsql security definer set search_path = '' as $$
declare v_atual bigint;
begin
  perform public.assistente_exigir_gestao(p_org, p_ator);
  if p_config is null or jsonb_typeof(p_config) <> 'object' or p_versao is null or p_versao < 0 then
    raise exception 'Configuração inválida.' using errcode = '22023';
  end if;
  select versao into v_atual from public.assistente_configuracao where organizacao_id = p_org for update;
  if coalesce(v_atual, 0) <> p_versao then return 'conflito'; end if;
  insert into public.assistente_configuracao (organizacao_id, config, versao, atualizado_por)
    values (p_org, p_config, p_versao + 1, p_ator)
    on conflict (organizacao_id) do update
      set config = excluded.config, versao = excluded.versao,
          atualizado_por = excluded.atualizado_por, atualizado_em = clock_timestamp();
  insert into public.assistente_configuracao_historico (organizacao_id, versao, config, ator_id)
    values (p_org, p_versao + 1, p_config, p_ator);
  -- O limite diário da tela vale de verdade: é a cota que reivindicar_geracao_ai_first já aplica.
  if jsonb_typeof(p_config->'canais'->'limiteDiario') = 'number' then
    update public.chatwoot_ai_runtime
      set limite_geracoes_dia = least(100, greatest(0, (p_config->'canais'->>'limiteDiario')::integer))
      where organizacao_id = p_org;
  end if;
  return 'aplicado';
end $$;
revoke all on function public.salvar_configuracao_assistente(uuid,uuid,jsonb,bigint) from public, anon, authenticated, service_role;
grant execute on function public.salvar_configuracao_assistente(uuid,uuid,jsonb,bigint) to service_role;

create function public.salvar_chave_api_assistente(p_org uuid, p_ator uuid, p_provedor text,
  p_chave_cifrada text, p_final text, p_situacao text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assistente_exigir_gestao(p_org, p_ator);
  insert into public.assistente_chave_api (organizacao_id, provedor, chave_cifrada, final_da_chave, situacao, testada_em, atualizado_por)
    values (p_org, p_provedor, p_chave_cifrada, p_final, p_situacao,
            case when p_situacao = 'nao_testada' then null else clock_timestamp() end, p_ator)
    on conflict (organizacao_id) do update
      set provedor = excluded.provedor, chave_cifrada = excluded.chave_cifrada, final_da_chave = excluded.final_da_chave,
          situacao = excluded.situacao, testada_em = excluded.testada_em,
          atualizado_por = excluded.atualizado_por, atualizado_em = clock_timestamp();
end $$;
revoke all on function public.salvar_chave_api_assistente(uuid,uuid,text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.salvar_chave_api_assistente(uuid,uuid,text,text,text,text) to service_role;

create function public.remover_chave_api_assistente(p_org uuid, p_ator uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform public.assistente_exigir_gestao(p_org, p_ator);
  delete from public.assistente_chave_api where organizacao_id = p_org;
  return found;
end $$;
revoke all on function public.remover_chave_api_assistente(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.remover_chave_api_assistente(uuid,uuid) to service_role;

-- Leitura do worker (sem ator humano): configuração e chave cifrada de uma
-- organização ativa. Decifrar acontece só no processo do worker.
create function public.configuracao_assistente_para_worker(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_config public.assistente_configuracao; v_chave public.assistente_chave_api;
begin
  perform 1 from public.organizacoes o where o.id = p_org and o.status = 'active';
  if not found then return null; end if;
  select * into v_config from public.assistente_configuracao where organizacao_id = p_org;
  if v_config.organizacao_id is null then return null; end if;
  select * into v_chave from public.assistente_chave_api where organizacao_id = p_org;
  return jsonb_build_object('config', v_config.config, 'versao', v_config.versao,
    'provedor', v_chave.provedor, 'chaveCifrada', v_chave.chave_cifrada);
end $$;
revoke all on function public.configuracao_assistente_para_worker(uuid) from public, anon, authenticated, service_role;
grant execute on function public.configuracao_assistente_para_worker(uuid) to service_role;
