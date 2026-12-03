-- 105_evidencias_foto_sac.sql
-- Forward-only. MSG-016: foto recebida do cliente vira evidência privada. Fica
-- em quarentena até um worker baixá-la da instância Chatwoot da conexão,
-- conferir formato e tamanho, passar no antivírus e gravar uma cópia nova (sem
-- metadados) no bucket privado `sac-evidencias`. Só a cópia limpa é vista, e
-- só por URL assinada curta emitida pelo servidor.
--
-- ESTADO ANTERIOR (cadeia 01-104):
--   - O contrato do webhook descarta `attachments`: a mensagem só com foto
--     chega ao espelho com conteúdo vazio e a foto se perde.
--   - Não existe evidência, quarentena nem bucket para fotos do SAC.
--
-- O QUE MUDA:
--   1. `sac_evidencias`: uma linha por anexo de imagem de mensagem recebida do
--      contato. Estados `pendente` → `processando` → `limpa` | `rejeitada`, e
--      `excluida` a qualquer momento. Lease e fencing como na outbox. A URL de
--      origem só existe enquanto a evidência não termina.
--   2. `sac_objetos_a_remover`: a fila que garante que exclusão (pelo
--      atendente ou em cascata da conversa) alcança o objeto no Storage.
--   3. Gatilho em `inbox_eventos_chatwoot`: quando o consumo do MSG-006 marca
--      o evento `processed`, os anexos de imagem do payload viram evidências
--      na MESMA transação. Só mensagem provada como recebida do contato.
--      Até 3 por mensagem; a quarta em diante já nasce rejeitada.
--   4. Funções do worker (reivindicar, concluir, fila de remoção), da leitura
--      e da exclusão. Só `service_role`; nenhuma tabela tem privilégio direto.
--
-- O QUE NÃO MUDA: `aplicar_evento_inbox_chatwoot`, espelhos, casos, outbox.
-- Nenhuma linha existente é alterada; eventos já processados não geram
-- evidência retroativa.
--
-- RECUPERAÇÃO: forward-only. Ver docs/operations/msg-016-runbook.md.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Evidências.
-- ---------------------------------------------------------------------------
create table if not exists public.sac_evidencias (
    id                 uuid primary key default gen_random_uuid(),
    organizacao_id     uuid not null references public.organizacoes(id) on delete cascade,
    conexao_id         uuid references public.conexoes_integracao(id) on delete set null,
    conversa_id_local  uuid not null,
    mensagem_id_local  uuid not null,
    caso_id            uuid,
    evento_origem_id   uuid,
    anexo_id_externo   text not null,
    posicao            smallint not null,
    origem_url         text,
    tamanho_declarado  bigint,
    status             text not null default 'pendente',
    motivo             text,
    tentativas         smallint not null default 0,
    max_tentativas     smallint not null default 5,
    disponivel_em      timestamptz not null default now(),
    lease_owner        text,
    lease_expires_at   timestamptz,
    fencing_token      bigint not null default 0,
    sha256             text,
    bytes              integer,
    mime_detectado     text,
    largura            integer,
    altura             integer,
    caminho_objeto     text,
    excluida_por       uuid,
    created_at         timestamptz not null default now(),
    updated_at         timestamptz not null default now(),
    concluida_em       timestamptz,
    constraint ck_sac_evidencias_status check (status in ('pendente', 'processando', 'limpa', 'rejeitada', 'excluida')),
    constraint ck_sac_evidencias_motivo check (motivo is null or motivo in (
        'tipo_nao_suportado', 'grande_demais', 'limite_por_mensagem', 'formato_invalido', 'dimensoes_invalidas',
        'malicioso', 'origem_recusada', 'url_expirada', 'indisponivel', 'conexao_indisponivel')),
    constraint ck_sac_evidencias_anexo check (anexo_id_externo ~ '^[0-9]{1,18}$'),
    constraint ck_sac_evidencias_posicao check (posicao between 1 and 10),
    constraint ck_sac_evidencias_origem check (origem_url is null or (origem_url ~ '^https?://' and length(origem_url) <= 2048)),
    constraint ck_sac_evidencias_tentativas check (tentativas between 0 and max_tentativas and max_tentativas between 1 and 10),
    constraint ck_sac_evidencias_sha check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
    constraint ck_sac_evidencias_mime check (mime_detectado is null or mime_detectado in ('image/jpeg', 'image/png', 'image/webp')),
    constraint ck_sac_evidencias_caminho check (caminho_objeto is null or caminho_objeto = organizacao_id::text || '/' || id::text || '.webp'),
    -- Cada estado carrega exatamente o que prova.
    constraint ck_sac_evidencias_estado check (
        (status = 'pendente' and motivo is null and caminho_objeto is null and origem_url is not null and lease_owner is null)
        or (status = 'processando' and motivo is null and caminho_objeto is null and origem_url is not null
            and lease_owner is not null and lease_expires_at is not null)
        or (status = 'limpa' and motivo is null and origem_url is null and lease_owner is null and caminho_objeto is not null
            and sha256 is not null and bytes between 1 and 5242880 and mime_detectado is not null
            and largura between 1 and 8192 and altura between 1 and 8192 and concluida_em is not null)
        or (status = 'rejeitada' and motivo is not null and origem_url is null and lease_owner is null
            and caminho_objeto is null and concluida_em is not null)
        or (status = 'excluida' and origem_url is null and lease_owner is null and caminho_objeto is null)),
    constraint uq_sac_evidencias_org_id unique (organizacao_id, id),
    constraint uq_sac_evidencias_anexo unique (organizacao_id, mensagem_id_local, anexo_id_externo),
    constraint fk_sac_evidencias_conversa foreign key (organizacao_id, conversa_id_local)
        references public.chatwoot_conversations(organizacao_id, id_local) on delete cascade,
    constraint fk_sac_evidencias_mensagem foreign key (organizacao_id, mensagem_id_local)
        references public.chatwoot_messages(organizacao_id, id_local) on delete cascade,
    constraint fk_sac_evidencias_caso foreign key (organizacao_id, caso_id)
        references public.sac_cases(organizacao_id, id) on delete set null (caso_id)
);

create index if not exists idx_sac_evidencias_elegiveis
    on public.sac_evidencias (disponivel_em)
    where status in ('pendente', 'processando');
create index if not exists idx_sac_evidencias_conversa
    on public.sac_evidencias (organizacao_id, conversa_id_local, created_at desc);
create index if not exists idx_sac_evidencias_caso
    on public.sac_evidencias (organizacao_id, caso_id);
create index if not exists idx_sac_evidencias_conexao
    on public.sac_evidencias (conexao_id);

alter table public.sac_evidencias enable row level security;
revoke all on public.sac_evidencias from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Fila de remoção de objetos.
-- ---------------------------------------------------------------------------
-- Sem FK para a organização: a remoção do objeto tem de sobreviver à remoção
-- da linha que o apontava, inclusive em cascata.
create table if not exists public.sac_objetos_a_remover (
    id               bigint generated always as identity primary key,
    organizacao_id   uuid not null,
    caminho          text not null,
    tentativas       smallint not null default 0,
    disponivel_em    timestamptz not null default now(),
    lease_owner      text,
    lease_expires_at timestamptz,
    created_at       timestamptz not null default now(),
    constraint ck_sac_objetos_a_remover_caminho check (caminho ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.webp$'),
    constraint uq_sac_objetos_a_remover_caminho unique (caminho)
);
create index if not exists idx_sac_objetos_a_remover_elegiveis on public.sac_objetos_a_remover (disponivel_em);

alter table public.sac_objetos_a_remover enable row level security;
revoke all on public.sac_objetos_a_remover from public, anon, authenticated, service_role;

create or replace function public.sac_enfileirar_remocao_objeto(p_organizacao_id uuid, p_caminho text)
returns void
language sql
security invoker
set search_path = ''
as $$
    insert into public.sac_objetos_a_remover (organizacao_id, caminho)
    values (p_organizacao_id, p_caminho)
    on conflict (caminho) do update set disponivel_em = least(public.sac_objetos_a_remover.disponivel_em, now());
$$;

-- Cascata (conversa ou organização removida) ou delete direto: o objeto vai junto.
create or replace function public.fn_sac_evidencia_removida()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if old.caminho_objeto is not null then
        perform public.sac_enfileirar_remocao_objeto(old.organizacao_id, old.caminho_objeto);
    end if;
    return old;
end;
$$;

drop trigger if exists tg_sac_evidencia_removida on public.sac_evidencias;
create trigger tg_sac_evidencia_removida
    after delete on public.sac_evidencias
    for each row execute function public.fn_sac_evidencia_removida();

-- ---------------------------------------------------------------------------
-- 3. Trilha.
-- ---------------------------------------------------------------------------
insert into public.catalogo_eventos_auditoria
    (nome, versao, produtor, severidade, ator_esperado, retention_dias, alerta_regra, descricao)
values
    ('sac.evidence_deleted', 1, 'sac', 'info', 'user', 1825, null,
     'Atendente excluiu uma foto recebida no atendimento; a cópia no Storage entra na fila de remoção.'),
    ('sac.evidence_blocked', 1, 'sac', 'warning', 'system', 1825, null,
     'Foto recebida no atendimento foi bloqueada pelo antivírus e não pode ser vista.')
on conflict (nome) do nothing;

create or replace function public.auditar_evidencia_sac(
    p_organizacao_id uuid,
    p_ator_id        uuid,
    p_acao           text,
    p_evidencia_id   uuid,
    p_metadata       jsonb
)
returns void
language sql
security invoker
set search_path = ''
as $$
    insert into public.eventos_auditoria_sistema (organizacao_id, actor_id, acao, recurso, recurso_id, correlation_id, metadata)
    values (p_organizacao_id, p_ator_id, p_acao, 'sac_evidencia', p_evidencia_id::text, null,
            case when p_ator_id is null then p_metadata || '{"_source": "system"}'::jsonb else p_metadata end);
$$;

-- ---------------------------------------------------------------------------
-- 4. Entrada: o consumo da inbox registra as fotos na mesma transação.
-- ---------------------------------------------------------------------------
create or replace function public.fn_sac_evidencias_do_evento()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_mensagem    uuid := (new.response_body ->> 'mensagemIdLocal')::uuid;
    v_conversa    uuid;
    v_caso        uuid := new.caso_id;
    v_anexo       jsonb;
    v_posicao     integer;
    v_imagens     integer := 0;
    v_id          text;
    v_url         text;
    v_tamanho     bigint;
begin
    if v_mensagem is null or jsonb_typeof(new.payload -> 'attachments') is distinct from 'array' then
        return new;
    end if;

    -- Prova positiva, relida do espelho: recebida, do contato, desta conexão.
    select m.conversa_id_local into v_conversa
      from public.chatwoot_messages m
     where m.organizacao_id = new.organizacao_id
       and m.id_local = v_mensagem
       and m.conexao_id is not distinct from new.conexao_id
       and m.message_type = 'incoming'
       and m.sender_type = 'contact';
    if v_conversa is null then
        return new;
    end if;

    if v_caso is null then
        select s.id into v_caso
          from public.sac_cases s
         where s.organizacao_id = new.organizacao_id
           and s.conversa_id_local = v_conversa
           and s.phase not in ('RESOLVED', 'CLOSED', 'CANCELLED');
    end if;

    for v_anexo, v_posicao in
        select a.value, a.ordinality::integer
          from jsonb_array_elements(new.payload -> 'attachments') with ordinality as a(value, ordinality)
         limit 20
    loop
        -- Só imagem vira evidência; áudio, vídeo e arquivo ficam fora deste ticket.
        continue when jsonb_typeof(v_anexo) <> 'object' or v_anexo ->> 'file_type' is distinct from 'image';
        v_id := v_anexo ->> 'id';
        v_url := v_anexo ->> 'data_url';
        continue when v_id is null or v_id !~ '^[0-9]{1,18}$';
        v_imagens := v_imagens + 1;
        exit when v_imagens > 10;
        v_tamanho := case when (v_anexo ->> 'file_size') ~ '^[0-9]{1,15}$' then (v_anexo ->> 'file_size')::bigint end;

        if v_imagens > 3 then
            insert into public.sac_evidencias as e
                (organizacao_id, conexao_id, conversa_id_local, mensagem_id_local, caso_id, evento_origem_id,
                 anexo_id_externo, posicao, tamanho_declarado, status, motivo, concluida_em)
            values (new.organizacao_id, new.conexao_id, v_conversa, v_mensagem, v_caso, new.id,
                    v_id, v_imagens, v_tamanho, 'rejeitada', 'limite_por_mensagem', now())
            on conflict (organizacao_id, mensagem_id_local, anexo_id_externo) do nothing;
        elsif v_url is null or v_url !~ '^https?://' or length(v_url) > 2048 then
            insert into public.sac_evidencias as e
                (organizacao_id, conexao_id, conversa_id_local, mensagem_id_local, caso_id, evento_origem_id,
                 anexo_id_externo, posicao, tamanho_declarado, status, motivo, concluida_em)
            values (new.organizacao_id, new.conexao_id, v_conversa, v_mensagem, v_caso, new.id,
                    v_id, v_imagens, v_tamanho, 'rejeitada', 'origem_recusada', now())
            on conflict (organizacao_id, mensagem_id_local, anexo_id_externo) do nothing;
        elsif v_tamanho is not null and v_tamanho > 5242880 then
            insert into public.sac_evidencias as e
                (organizacao_id, conexao_id, conversa_id_local, mensagem_id_local, caso_id, evento_origem_id,
                 anexo_id_externo, posicao, tamanho_declarado, status, motivo, concluida_em)
            values (new.organizacao_id, new.conexao_id, v_conversa, v_mensagem, v_caso, new.id,
                    v_id, v_imagens, v_tamanho, 'rejeitada', 'grande_demais', now())
            on conflict (organizacao_id, mensagem_id_local, anexo_id_externo) do nothing;
        else
            insert into public.sac_evidencias as e
                (organizacao_id, conexao_id, conversa_id_local, mensagem_id_local, caso_id, evento_origem_id,
                 anexo_id_externo, posicao, origem_url, tamanho_declarado)
            values (new.organizacao_id, new.conexao_id, v_conversa, v_mensagem, v_caso, new.id,
                    v_id, v_imagens, v_url, v_tamanho)
            on conflict (organizacao_id, mensagem_id_local, anexo_id_externo) do nothing;
        end if;
    end loop;
    return new;
end;
$$;

drop trigger if exists tg_sac_evidencias_do_evento on public.inbox_eventos_chatwoot;
create trigger tg_sac_evidencias_do_evento
    after update of status on public.inbox_eventos_chatwoot
    for each row
    when (new.status = 'processed' and old.status is distinct from 'processed'
          and new.event_type in ('message_created', 'message_updated'))
    execute function public.fn_sac_evidencias_do_evento();

-- ---------------------------------------------------------------------------
-- 5. Worker: reivindicar e concluir.
-- ---------------------------------------------------------------------------
create or replace function public.reivindicar_evidencias_sac(
    p_worker     text,
    p_limite     integer,
    p_lease_seg  integer
)
returns table (
    evidencia_id      uuid,
    organizacao_id    uuid,
    conexao_id        uuid,
    origem_url        text,
    tamanho_declarado bigint,
    tentativas        smallint,
    fencing_token     bigint
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
    if p_worker is null or length(p_worker) not between 1 and 128
       or p_limite is null or p_limite not between 1 and 20
       or p_lease_seg is null or p_lease_seg not between 30 and 600 then
        raise exception 'MSG-016: claim invalido' using errcode = '22023';
    end if;

    -- Tentativas esgotadas (inclusive por queda com lease vencida) terminam aqui.
    update public.sac_evidencias e
       set status = 'rejeitada', motivo = 'indisponivel', origem_url = null,
           lease_owner = null, lease_expires_at = null, concluida_em = now(), updated_at = now()
     where e.id in (
        select x.id from public.sac_evidencias x
         where x.tentativas >= x.max_tentativas
           and (x.status = 'pendente' or (x.status = 'processando' and x.lease_expires_at <= clock_timestamp()))
         for update skip locked);

    return query
    with alvo as (
        select x.id
          from public.sac_evidencias x
         where (x.status = 'pendente' and x.disponivel_em <= now())
            or (x.status = 'processando' and x.lease_expires_at <= clock_timestamp())
         order by x.disponivel_em, x.created_at
         limit p_limite
         for update skip locked
    )
    update public.sac_evidencias e
       set status = 'processando',
           tentativas = e.tentativas + 1,
           fencing_token = e.fencing_token + 1,
           lease_owner = p_worker,
           lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seg),
           updated_at = now()
      from alvo
     where e.id = alvo.id
    returning e.id, e.organizacao_id, e.conexao_id, e.origem_url, e.tamanho_declarado, e.tentativas, e.fencing_token;
end;
$$;

create or replace function public.concluir_evidencia_sac(
    p_evidencia_id uuid,
    p_worker       text,
    p_fencing      bigint,
    p_desfecho     text,
    p_motivo       text,
    p_sha256       text,
    p_bytes        integer,
    p_mime         text,
    p_largura      integer,
    p_altura       integer,
    p_caminho      text,
    p_retry_seg    integer default 60
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_e record;
begin
    if p_evidencia_id is null or p_desfecho is null or p_desfecho not in ('limpa', 'rejeitada', 'falha')
       or (p_desfecho = 'rejeitada' and p_motivo is null)
       or (p_desfecho = 'limpa' and p_caminho is null)
       or p_retry_seg is null or p_retry_seg not between 1 and 86400 then
        raise exception 'MSG-016: conclusao invalida' using errcode = '22023';
    end if;

    select e.* into v_e from public.sac_evidencias e where e.id = p_evidencia_id for update;
    if not found
       or v_e.status <> 'processando'
       or v_e.lease_owner is distinct from p_worker
       or v_e.fencing_token <> p_fencing
       or v_e.lease_expires_at <= clock_timestamp() then
        -- O worker pode ter gravado a cópia antes de perder a posse. Se a
        -- evidência já terminou sem ela (excluída, rejeitada), o objeto vai
        -- para a fila: estado terminal nunca volta a gravar no mesmo caminho.
        -- Pendente ou reivindicada de novo, a próxima gravação sobrescreve.
        if found and p_caminho is not null
           and p_caminho = v_e.organizacao_id::text || '/' || v_e.id::text || '.webp'
           and v_e.status in ('rejeitada', 'excluida') then
            perform public.sac_enfileirar_remocao_objeto(v_e.organizacao_id, p_caminho);
        end if;
        return 'posse_perdida';
    end if;

    if p_desfecho = 'limpa' then
        update public.sac_evidencias e
           set status = 'limpa', motivo = null, origem_url = null, lease_owner = null, lease_expires_at = null,
               sha256 = p_sha256, bytes = p_bytes, mime_detectado = p_mime, largura = p_largura, altura = p_altura,
               caminho_objeto = p_caminho, concluida_em = now(), updated_at = now()
         where e.id = p_evidencia_id;
        return 'limpa';
    end if;

    if p_desfecho = 'falha' and v_e.tentativas < v_e.max_tentativas then
        update public.sac_evidencias e
           set status = 'pendente', lease_owner = null, lease_expires_at = null,
               disponivel_em = now() + make_interval(secs => p_retry_seg), updated_at = now()
         where e.id = p_evidencia_id;
        return 'pendente';
    end if;

    update public.sac_evidencias e
       set status = 'rejeitada', motivo = case when p_desfecho = 'falha' then 'indisponivel' else p_motivo end,
           origem_url = null, lease_owner = null, lease_expires_at = null,
           sha256 = p_sha256, bytes = p_bytes, mime_detectado = p_mime,
           concluida_em = now(), updated_at = now()
     where e.id = p_evidencia_id;
    if p_desfecho = 'rejeitada' and p_motivo = 'malicioso' then
        perform public.auditar_evidencia_sac(v_e.organizacao_id, null, 'sac.evidence_blocked', v_e.id,
            jsonb_build_object('conversa_id_local', v_e.conversa_id_local, 'caso_id', v_e.caso_id, 'sha256', p_sha256));
    end if;
    return 'rejeitada';
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Worker: fila de remoção de objetos.
-- ---------------------------------------------------------------------------
create or replace function public.reivindicar_remocoes_objetos_sac(
    p_worker    text,
    p_limite    integer,
    p_lease_seg integer
)
returns table (remocao_id bigint, caminho text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
    if p_worker is null or length(p_worker) not between 1 and 128
       or p_limite is null or p_limite not between 1 and 50
       or p_lease_seg is null or p_lease_seg not between 30 and 600 then
        raise exception 'MSG-016: claim de remocao invalido' using errcode = '22023';
    end if;

    return query
    with alvo as (
        select r.id from public.sac_objetos_a_remover r
         where r.disponivel_em <= now()
           and (r.lease_expires_at is null or r.lease_expires_at <= clock_timestamp())
           -- Nunca apagar a cópia de uma evidência que ainda vale ou ainda pode gravar.
           and not exists (select 1 from public.sac_evidencias e
                            where e.organizacao_id = r.organizacao_id
                              and e.organizacao_id::text || '/' || e.id::text || '.webp' = r.caminho
                              and e.status in ('pendente', 'processando', 'limpa'))
         order by r.disponivel_em
         limit p_limite
         for update skip locked
    )
    update public.sac_objetos_a_remover r
       set lease_owner = p_worker, lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seg),
           tentativas = least(r.tentativas + 1, 32000)
      from alvo
     where r.id = alvo.id
    returning r.id, r.caminho;
end;
$$;

create or replace function public.concluir_remocao_objeto_sac(
    p_remocao_id bigint,
    p_worker     text,
    p_removido   boolean
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_r record;
begin
    select r.* into v_r from public.sac_objetos_a_remover r where r.id = p_remocao_id for update;
    if not found or v_r.lease_owner is distinct from p_worker then
        return 'posse_perdida';
    end if;
    if p_removido then
        delete from public.sac_objetos_a_remover r where r.id = p_remocao_id;
        return 'removido';
    end if;
    update public.sac_objetos_a_remover r
       set lease_owner = null, lease_expires_at = null,
           disponivel_em = now() + make_interval(secs => least(3600, 30 * power(2, least(r.tentativas, 7))::integer))
     where r.id = p_remocao_id;
    return 'adiado';
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Leitura e exclusão (rotas do cockpit, organização da sessão).
-- ---------------------------------------------------------------------------
create or replace function public.listar_evidencias_da_conversa_sac(
    p_organizacao_id    uuid,
    p_conversa_id_local uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    if p_organizacao_id is null or p_conversa_id_local is null then
        raise exception 'MSG-016: leitura invalida' using errcode = '22023';
    end if;
    if not exists (select 1 from public.chatwoot_conversations c
                    where c.organizacao_id = p_organizacao_id and c.id_local = p_conversa_id_local) then
        return jsonb_build_object('resultado', 'conversa_inexistente');
    end if;
    return jsonb_build_object('resultado', 'lista', 'evidencias', coalesce((
        select jsonb_agg(jsonb_build_object(
                   'id', e.id, 'mensagem_id', e.mensagem_id_local, 'caso_id', e.caso_id, 'posicao', e.posicao,
                   'status', e.status, 'motivo', e.motivo, 'mime', e.mime_detectado, 'bytes', e.bytes,
                   'largura', e.largura, 'altura', e.altura, 'caminho_objeto', e.caminho_objeto,
                   'recebida_em', e.created_at, 'concluida_em', e.concluida_em)
                 order by e.created_at desc, e.posicao)
          from (select * from public.sac_evidencias x
                 where x.organizacao_id = p_organizacao_id
                   and x.conversa_id_local = p_conversa_id_local
                   and x.status <> 'excluida'
                 order by x.created_at desc, x.posicao
                 limit 30) e), '[]'::jsonb));
end;
$$;

create or replace function public.excluir_evidencia_sac(
    p_organizacao_id uuid,
    p_evidencia_id   uuid,
    p_ator_id        uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_e record;
begin
    if p_organizacao_id is null or p_evidencia_id is null or p_ator_id is null then
        raise exception 'MSG-016: exclusao invalida' using errcode = '22023';
    end if;
    select e.* into v_e from public.sac_evidencias e
     where e.organizacao_id = p_organizacao_id and e.id = p_evidencia_id
       for update;
    if not found then
        return 'inexistente';
    end if;
    if v_e.status = 'excluida' then
        return 'ja_excluida';
    end if;

    -- Fencing avança: um worker em curso perde a posse e não grava a cópia.
    update public.sac_evidencias e
       set status = 'excluida', motivo = null, origem_url = null, caminho_objeto = null,
           lease_owner = null, lease_expires_at = null, fencing_token = e.fencing_token + 1,
           excluida_por = p_ator_id, concluida_em = coalesce(e.concluida_em, now()), updated_at = now()
     where e.id = p_evidencia_id;
    if v_e.caminho_objeto is not null then
        perform public.sac_enfileirar_remocao_objeto(v_e.organizacao_id, v_e.caminho_objeto);
    end if;
    perform public.auditar_evidencia_sac(p_organizacao_id, p_ator_id, 'sac.evidence_deleted', p_evidencia_id,
        jsonb_build_object('conversa_id_local', v_e.conversa_id_local, 'caso_id', v_e.caso_id, 'status_anterior', v_e.status));
    return 'excluida';
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Superfície: só o servidor, e só pelas funções.
-- ---------------------------------------------------------------------------
revoke all on function public.sac_enfileirar_remocao_objeto(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.fn_sac_evidencia_removida() from public, anon, authenticated, service_role;
revoke all on function public.auditar_evidencia_sac(uuid, uuid, text, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.fn_sac_evidencias_do_evento() from public, anon, authenticated, service_role;
revoke all on function public.reivindicar_evidencias_sac(text, integer, integer) from public, anon, authenticated;
revoke all on function public.concluir_evidencia_sac(uuid, text, bigint, text, text, text, integer, text, integer, integer, text, integer) from public, anon, authenticated;
revoke all on function public.reivindicar_remocoes_objetos_sac(text, integer, integer) from public, anon, authenticated;
revoke all on function public.concluir_remocao_objeto_sac(bigint, text, boolean) from public, anon, authenticated;
revoke all on function public.listar_evidencias_da_conversa_sac(uuid, uuid) from public, anon, authenticated;
revoke all on function public.excluir_evidencia_sac(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.reivindicar_evidencias_sac(text, integer, integer) to service_role;
grant execute on function public.concluir_evidencia_sac(uuid, text, bigint, text, text, text, integer, text, integer, integer, text, integer) to service_role;
grant execute on function public.reivindicar_remocoes_objetos_sac(text, integer, integer) to service_role;
grant execute on function public.concluir_remocao_objeto_sac(bigint, text, boolean) to service_role;
grant execute on function public.listar_evidencias_da_conversa_sac(uuid, uuid) to service_role;
grant execute on function public.excluir_evidencia_sac(uuid, uuid, uuid) to service_role;

do $$
begin
    if has_table_privilege('authenticated', 'public.sac_evidencias', 'select')
       or has_table_privilege('anon', 'public.sac_evidencias', 'select')
       or has_table_privilege('service_role', 'public.sac_evidencias', 'select')
       or has_table_privilege('service_role', 'public.sac_evidencias', 'update')
       or has_table_privilege('service_role', 'public.sac_objetos_a_remover', 'select')
       or has_table_privilege('authenticated', 'public.sac_objetos_a_remover', 'select')
       or has_function_privilege('authenticated', 'public.listar_evidencias_da_conversa_sac(uuid,uuid)', 'execute')
       or has_function_privilege('anon', 'public.excluir_evidencia_sac(uuid,uuid,uuid)', 'execute')
       or has_function_privilege('authenticated', 'public.reivindicar_evidencias_sac(text,integer,integer)', 'execute')
       or has_function_privilege('service_role', 'public.sac_enfileirar_remocao_objeto(uuid,text)', 'execute')
       or has_function_privilege('service_role', 'public.fn_sac_evidencias_do_evento()', 'execute') then
        raise exception 'MSG-016: superficie de evidencias exposta.';
    end if;
end;
$$;
