-- evidencias_foto_sac.test.sql
-- MSG-016, contra o schema canônico completo: o consumo da inbox registra as
-- fotos da mensagem do contato na mesma transação; até 3 por mensagem; o
-- worker reivindica com lease e fencing, e só a posse vigente conclui; falha
-- volta à fila até esgotar; leitura e exclusão ficam presas à organização;
-- exclusão (direta ou em cascata) alcança o objeto pela fila de remoção; o
-- navegador não chega a nada.

begin;

select plan(32);

set local request.jwt.claim.role = 'service_role';

insert into auth.users (id, email) values
    ('ed000000-0000-4000-8000-0000000000a0', 'dona-a-m16@orbita.test'),
    ('ed000000-0000-4000-8000-0000000000b0', 'dona-b-m16@orbita.test');
insert into public.organizacoes (id, nome, slug, status) values
    ('ed000000-0000-4000-8000-00000000000a', 'Org A M16', 'org-a-m16', 'active'),
    ('ed000000-0000-4000-8000-00000000000b', 'Org B M16', 'org-b-m16', 'active');
insert into public.membros_organizacao (organizacao_id, user_id, papel) values
    ('ed000000-0000-4000-8000-00000000000a', 'ed000000-0000-4000-8000-0000000000a0', 'owner'),
    ('ed000000-0000-4000-8000-00000000000b', 'ed000000-0000-4000-8000-0000000000b0', 'owner');
insert into public.conexoes_integracao (id, organizacao_id, provedor, nome, status) values
    ('ed000000-0000-4000-8000-0000000000c1', 'ed000000-0000-4000-8000-00000000000a', 'chatwoot', 'A1', 'conectado'),
    ('ed000000-0000-4000-8000-0000000000d1', 'ed000000-0000-4000-8000-00000000000b', 'chatwoot', 'B1', 'conectado');

-- Função que escreve e conferência rodam em comandos separados: no mesmo
-- comando, a conferência veria o snapshot de antes da escrita.
create temp table t_r (nome text primary key, valor text) on commit drop;
create function pg_temp.r(p_nome text) returns text language sql as $$ select valor from t_r where nome = p_nome; $$;

create temp table t_claim on commit drop as
    select null::uuid evidencia_id, null::uuid organizacao_id, null::uuid conexao_id, null::text origem_url,
           null::bigint tamanho_declarado, null::smallint tentativas, null::bigint fencing_token where false;

create function pg_temp.img(p_id int, p_tamanho bigint default 1000, p_url text default 'http://chatwoot.lab/rails/active_storage/blobs/redirect/x/f.jpg')
returns jsonb language sql as $$
    select jsonb_build_object('id', p_id, 'file_type', 'image', 'data_url', p_url, 'file_size', p_tamanho);
$$;

-- Uma entrega pela inbox, consumida pelo caminho real do MSG-006.
create function pg_temp.inbox(p_org uuid, p_conexao uuid, p_chave text, p_msg int, p_conv int, p_tipo text, p_remetente text,
                              p_anexos jsonb, p_evento text default 'message_created')
returns text language plpgsql as $$
declare
    v_evento uuid;
    v_token bigint;
begin
    select evento_id into v_evento from public.aceitar_entrega_inbox_chatwoot(
        p_org, p_conexao, null, 1, null, p_chave, p_evento, jsonb_build_object('event', p_evento, 'attachments', p_anexos));
    select r.fencing_token into v_token
      from public.reivindicar_eventos_inbox_chatwoot('w-inbox', 50, 60, 'epoch'::timestamptz) r
     where r.evento_id = v_evento;
    return (select a.disposicao from public.aplicar_evento_inbox_chatwoot(v_evento, 'w-inbox', v_token,
        jsonb_build_object(
            'evento', p_evento, 'acao', 'espelhar', 'account_id', '1',
            'abre_caso', p_evento = 'message_created' and p_tipo = 'incoming' and p_remetente = 'contact',
            'contato', jsonb_build_object('id', 30, 'nome', 'Contato'),
            'conversa', jsonb_build_object('id', p_conv, 'contato_id', 30, 'status', 'open', 'inbox_id', 1, 'canal', 'Channel::Api'),
            'mensagem', jsonb_build_object('id', p_msg, 'conversa_id', p_conv, 'conteudo', '', 'tipo', p_tipo,
                                           'remetente_tipo', p_remetente,
                                           'modo', case when p_evento = 'message_created' then 'preservar' else 'sobrescrever' end))) a);
end;
$$;

create function pg_temp.mensagem(p_conexao uuid, p_msg int) returns uuid language sql as $$
    select id_local from public.chatwoot_messages where conexao_id = p_conexao and id_externo = p_msg::text;
$$;
create function pg_temp.conversa(p_conexao uuid, p_conv int) returns uuid language sql as $$
    select id_local from public.chatwoot_conversations where conexao_id = p_conexao and id_externo = p_conv::text;
$$;
create function pg_temp.ev(p_msg int, p_anexo int) returns public.sac_evidencias language sql as $$
    select e.* from public.sac_evidencias e
     where e.mensagem_id_local = pg_temp.mensagem('ed000000-0000-4000-8000-0000000000c1', p_msg) and e.anexo_id_externo = p_anexo::text;
$$;
create function pg_temp.reivindicar(p_worker text default 'w-evid') returns int language plpgsql as $$
begin
    delete from t_claim;
    insert into t_claim select * from public.reivindicar_evidencias_sac(p_worker, 20, 60);
    return (select count(*)::int from t_claim);
end;
$$;
create function pg_temp.caminho(p_e public.sac_evidencias) returns text language sql as $$
    select p_e.organizacao_id::text || '/' || p_e.id::text || '.webp';
$$;
create function pg_temp.limpa(p_e public.sac_evidencias, p_worker text default 'w-evid') returns text language sql as $$
    select public.concluir_evidencia_sac(p_e.id, p_worker, p_e.fencing_token, 'limpa', null, repeat('a', 64), 1000, 'image/jpeg',
                                         640, 480, pg_temp.caminho(p_e), 60);
$$;

-- ---------------------------------------------------------------------------
-- Superfície.
-- ---------------------------------------------------------------------------
select ok((select relrowsecurity from pg_class where oid = 'public.sac_evidencias'::regclass)
          and not has_table_privilege('authenticated', 'public.sac_evidencias', 'select')
          and not has_table_privilege('anon', 'public.sac_evidencias', 'select'),
          '1. sac_evidencias com RLS e fora do navegador');
select ok(not has_table_privilege('service_role', 'public.sac_evidencias', 'select')
          and not has_table_privilege('service_role', 'public.sac_evidencias', 'update')
          and not has_table_privilege('service_role', 'public.sac_objetos_a_remover', 'select')
          and not has_table_privilege('service_role', 'public.sac_objetos_a_remover', 'delete'),
          '2. o servidor só chega às tabelas pelas funções');
select ok(not has_function_privilege('authenticated', 'public.listar_evidencias_da_conversa_sac(uuid,uuid)', 'execute')
          and not has_function_privilege('authenticated', 'public.excluir_evidencia_sac(uuid,uuid,uuid)', 'execute')
          and not has_function_privilege('anon', 'public.reivindicar_evidencias_sac(text,integer,integer)', 'execute')
          and has_function_privilege('service_role', 'public.concluir_evidencia_sac(uuid,text,bigint,text,text,text,integer,text,integer,integer,text,integer)', 'execute')
          and not has_function_privilege('service_role', 'public.sac_enfileirar_remocao_objeto(uuid,text)', 'execute'),
          '3. só o servidor executa; auxiliares nem ele');

-- ---------------------------------------------------------------------------
-- Entrada.
-- ---------------------------------------------------------------------------
select pg_temp.inbox('ed000000-0000-4000-8000-00000000000a', 'ed000000-0000-4000-8000-0000000000c1', 'm16-a-1', 1601, 60,
                     'incoming', 'contact',
                     jsonb_build_array(pg_temp.img(11), jsonb_build_object('id', 12, 'file_type', 'audio', 'data_url', 'http://chatwoot.lab/a.ogg'),
                                       pg_temp.img(13, 2048)));
select is((select array_agg(status || ':' || posicao order by posicao) from public.sac_evidencias
            where mensagem_id_local = pg_temp.mensagem('ed000000-0000-4000-8000-0000000000c1', 1601)),
          array['pendente:1', 'pendente:2'],
          '4. duas fotos da mensagem do contato viram evidências pendentes; o áudio fica fora');
select ok((pg_temp.ev(1601, 11)).caso_id is not null
          and (pg_temp.ev(1601, 11)).caso_id = (select id from public.sac_cases where conversa_id_local = pg_temp.conversa('ed000000-0000-4000-8000-0000000000c1', 60))
          and (pg_temp.ev(1601, 13)).tamanho_declarado = 2048 and (pg_temp.ev(1601, 13)).origem_url like 'http://chatwoot.lab/%',
          '5. a evidência aponta o caso da conversa e guarda a origem só enquanto pendente');

select pg_temp.inbox('ed000000-0000-4000-8000-00000000000a', 'ed000000-0000-4000-8000-0000000000c1', 'm16-a-2', 1602, 60,
                     'incoming', 'contact',
                     jsonb_build_array(pg_temp.img(21), pg_temp.img(22), pg_temp.img(23), pg_temp.img(24), pg_temp.img(25)));
select is((select array_agg(status || ':' || coalesce(motivo, '-') || ':' || (origem_url is null) order by posicao) from public.sac_evidencias
            where mensagem_id_local = pg_temp.mensagem('ed000000-0000-4000-8000-0000000000c1', 1602)),
          array['pendente:-:false', 'pendente:-:false', 'pendente:-:false', 'rejeitada:limite_por_mensagem:true', 'rejeitada:limite_por_mensagem:true'],
          '6. até 3 por mensagem; a quarta em diante já nasce rejeitada, sem origem');

select pg_temp.inbox('ed000000-0000-4000-8000-00000000000a', 'ed000000-0000-4000-8000-0000000000c1', 'm16-a-3', 1603, 60,
                     'incoming', 'contact',
                     jsonb_build_array(pg_temp.img(31, 6000000), pg_temp.img(32, 10, 'javascript:alert(1)'), jsonb_build_object('id', 'x', 'file_type', 'image')));
select is((select array_agg(anexo_id_externo || ':' || motivo order by posicao) from public.sac_evidencias
            where mensagem_id_local = pg_temp.mensagem('ed000000-0000-4000-8000-0000000000c1', 1603)),
          array['31:grande_demais', '32:origem_recusada'],
          '7. tamanho declarado acima de 5 MiB e origem que não é http(s) são recusados na entrada; id inválido nem entra');

select pg_temp.inbox('ed000000-0000-4000-8000-00000000000a', 'ed000000-0000-4000-8000-0000000000c1', 'm16-a-4', 1604, 60,
                     'outgoing', 'user', jsonb_build_array(pg_temp.img(41)));
select is((select count(*)::int from public.sac_evidencias
            where mensagem_id_local = pg_temp.mensagem('ed000000-0000-4000-8000-0000000000c1', 1604)), 0,
          '8. foto enviada pelo atendente não vira evidência');

select pg_temp.inbox('ed000000-0000-4000-8000-00000000000a', 'ed000000-0000-4000-8000-0000000000c1', 'm16-a-1-edit', 1601, 60,
                     'incoming', 'contact', jsonb_build_array(pg_temp.img(11), pg_temp.img(13, 2048)), 'message_updated');
select is((select count(*)::int from public.sac_evidencias
            where mensagem_id_local = pg_temp.mensagem('ed000000-0000-4000-8000-0000000000c1', 1601)), 2,
          '9. a mesma foto de novo (edição, reentrega) não duplica');

select pg_temp.inbox('ed000000-0000-4000-8000-00000000000b', 'ed000000-0000-4000-8000-0000000000d1', 'm16-b-1', 1691, 69,
                     'incoming', 'contact', jsonb_build_array(pg_temp.img(91)));

-- ---------------------------------------------------------------------------
-- Worker.
-- ---------------------------------------------------------------------------
select is(pg_temp.reivindicar(), 6, '10. o claim pega as seis pendentes (cinco de A, uma de B)');
select ok((pg_temp.ev(1601, 11)).status = 'processando' and (pg_temp.ev(1601, 11)).tentativas = 1
          and (select fencing_token from t_claim where evidencia_id = (pg_temp.ev(1601, 11)).id) = (pg_temp.ev(1601, 11)).fencing_token,
          '11. reivindicada: processando, uma tentativa, fencing devolvido ao worker');
select is((select count(*)::int from public.reivindicar_evidencias_sac('w-outro', 20, 60)), 0,
          '12. com a lease vigente, outro worker não pega nada');

select is(public.concluir_evidencia_sac((pg_temp.ev(1601, 11)).id, 'w-evid', (pg_temp.ev(1601, 11)).fencing_token - 1, 'limpa', null,
          repeat('a', 64), 1000, 'image/jpeg', 640, 480, pg_temp.caminho(pg_temp.ev(1601, 11)), 60),
          'posse_perdida', '13. fencing antigo não conclui');
select is(pg_temp.limpa(pg_temp.ev(1601, 11)), 'limpa', '14. a posse vigente conclui limpa');
select ok((pg_temp.ev(1601, 11)).origem_url is null and (pg_temp.ev(1601, 11)).caminho_objeto = pg_temp.caminho(pg_temp.ev(1601, 11))
          and (pg_temp.ev(1601, 11)).lease_owner is null,
          '15. limpa: sem origem, com o caminho da própria evidência');
select throws_ok(format($$select public.concluir_evidencia_sac(%L, 'w-evid', %s, 'limpa', null, repeat('b', 64), 10, 'image/png',
                                 1, 1, %L, 60)$$,
                        (pg_temp.ev(1601, 13)).id, (pg_temp.ev(1601, 13)).fencing_token, pg_temp.caminho(pg_temp.ev(1601, 11))),
                 '23514', null, '16. caminho de outra evidência é recusado pela constraint');

select is(public.concluir_evidencia_sac((pg_temp.ev(1601, 13)).id, 'w-evid', (pg_temp.ev(1601, 13)).fencing_token, 'falha', null,
          null, null, null, null, null, null, 300), 'pendente', '17. falha volta à fila');
insert into t_r values ('claim18', pg_temp.reivindicar('w-outro')::text);
select ok((pg_temp.ev(1601, 13)).status = 'pendente' and (pg_temp.ev(1601, 13)).disponivel_em > now() + interval '4 minutes'
          and pg_temp.r('claim18') = '0',
          '18. com espera: não é reivindicada antes da hora');

select is(public.concluir_evidencia_sac((pg_temp.ev(1602, 21)).id, 'w-evid', (pg_temp.ev(1602, 21)).fencing_token, 'rejeitada', 'malicioso',
          repeat('c', 64), 68, 'image/jpeg', null, null, null, 60), 'rejeitada', '19. antivírus acusa: rejeitada');
select is((select count(*)::int from public.eventos_auditoria_sistema
            where acao = 'sac.evidence_blocked' and recurso_id = (pg_temp.ev(1602, 21)).id::text
              and organizacao_id = 'ed000000-0000-4000-8000-00000000000a'), 1,
          '20. o bloqueio fica na trilha, sem conteúdo');

update public.sac_evidencias set tentativas = max_tentativas, disponivel_em = now() - interval '1 minute'
 where id = (pg_temp.ev(1601, 13)).id;
select pg_temp.reivindicar('w-outro');
select ok((pg_temp.ev(1601, 13)).status = 'rejeitada' and (pg_temp.ev(1601, 13)).motivo = 'indisponivel'
          and (pg_temp.ev(1601, 13)).origem_url is null,
          '21. tentativas esgotadas: rejeitada por indisponível');

update public.sac_evidencias set lease_expires_at = clock_timestamp() - interval '1 second' where id = (pg_temp.ev(1602, 22)).id;
insert into t_r values ('claim22', pg_temp.reivindicar('w-novo')::text);
select ok(pg_temp.r('claim22') = '1' and (select evidencia_id from t_claim) = (pg_temp.ev(1602, 22)).id
          and (pg_temp.ev(1602, 22)).tentativas = 2,
          '22. lease vencida (worker caiu): outro worker retoma, com tentativa contada');
select is(public.concluir_evidencia_sac((pg_temp.ev(1602, 22)).id, 'w-evid', (pg_temp.ev(1602, 22)).fencing_token - 1, 'limpa', null,
          repeat('a', 64), 1000, 'image/jpeg', 640, 480, pg_temp.caminho(pg_temp.ev(1602, 22)), 60),
          'posse_perdida', '23. o worker antigo não conclui depois de perder a lease');

-- ---------------------------------------------------------------------------
-- Leitura e exclusão.
-- ---------------------------------------------------------------------------
select ok(public.listar_evidencias_da_conversa_sac('ed000000-0000-4000-8000-00000000000a', pg_temp.conversa('ed000000-0000-4000-8000-0000000000c1', 60)) ->> 'resultado' = 'lista'
          and jsonb_array_length(public.listar_evidencias_da_conversa_sac('ed000000-0000-4000-8000-00000000000a', pg_temp.conversa('ed000000-0000-4000-8000-0000000000c1', 60)) -> 'evidencias') = 9,
          '24. a organização lê as fotos da conversa');
select is(public.listar_evidencias_da_conversa_sac('ed000000-0000-4000-8000-00000000000b', pg_temp.conversa('ed000000-0000-4000-8000-0000000000c1', 60)),
          '{"resultado": "conversa_inexistente"}'::jsonb, '25. outra organização não vê a conversa');

select is(public.excluir_evidencia_sac('ed000000-0000-4000-8000-00000000000b', (pg_temp.ev(1601, 11)).id, 'ed000000-0000-4000-8000-0000000000b0'),
          'inexistente', '26. outra organização não exclui');
select is(public.excluir_evidencia_sac('ed000000-0000-4000-8000-00000000000a', (pg_temp.ev(1601, 11)).id, 'ed000000-0000-4000-8000-0000000000a0'),
          'excluida', '27. a organização exclui a foto limpa');
insert into t_r values ('excluir28', public.excluir_evidencia_sac('ed000000-0000-4000-8000-00000000000a', (pg_temp.ev(1601, 11)).id, 'ed000000-0000-4000-8000-0000000000a0'));
select ok((pg_temp.ev(1601, 11)).caminho_objeto is null and (pg_temp.ev(1601, 11)).status = 'excluida'
          and exists (select 1 from public.sac_objetos_a_remover where caminho = pg_temp.caminho(pg_temp.ev(1601, 11)))
          and exists (select 1 from public.eventos_auditoria_sistema where acao = 'sac.evidence_deleted' and recurso_id = (pg_temp.ev(1601, 11)).id::text)
          and pg_temp.r('excluir28') = 'ja_excluida',
          '28. excluída: some da leitura, o objeto entra na fila, a trilha registra, e repetir não faz nada');

-- Excluída enquanto o worker processava: ele perde a posse e a cópia que gravou vai para a fila.
select public.excluir_evidencia_sac('ed000000-0000-4000-8000-00000000000a', (pg_temp.ev(1602, 22)).id, 'ed000000-0000-4000-8000-0000000000a0');
insert into t_r values ('concluir29', public.concluir_evidencia_sac((pg_temp.ev(1602, 22)).id, 'w-novo', (select fencing_token from t_claim), 'limpa', null,
          repeat('a', 64), 1000, 'image/jpeg', 640, 480, pg_temp.caminho(pg_temp.ev(1602, 22)), 60));
select ok(pg_temp.r('concluir29') = 'posse_perdida' and (pg_temp.ev(1602, 22)).caminho_objeto is null
          and exists (select 1 from public.sac_objetos_a_remover where caminho = pg_temp.caminho(pg_temp.ev(1602, 22))),
          '29. excluída no meio do processamento: o worker não grava e a cópia vai para a fila de remoção');

-- ---------------------------------------------------------------------------
-- Fila de remoção.
-- ---------------------------------------------------------------------------
-- Uma foto limpa nunca é apagada pela fila, mesmo com o caminho lá por engano.
update public.sac_evidencias set status = 'processando', lease_owner = 'w-evid', lease_expires_at = clock_timestamp() + interval '1 minute'
 where id = (pg_temp.ev(1602, 23)).id;
select pg_temp.limpa(pg_temp.ev(1602, 23));
insert into public.sac_objetos_a_remover (organizacao_id, caminho) values ((pg_temp.ev(1602, 23)).organizacao_id, pg_temp.caminho(pg_temp.ev(1602, 23)));
insert into t_r select 'rem30', string_agg(caminho, ',' order by caminho) from public.reivindicar_remocoes_objetos_sac('w-rem', 50, 60);
select ok(pg_temp.r('rem30') = (select string_agg(c, ',' order by c) from (values (pg_temp.caminho(pg_temp.ev(1601, 11))), (pg_temp.caminho(pg_temp.ev(1602, 22)))) v(c)),
          '30. a fila entrega as cópias das excluídas e pula a de uma foto limpa');
insert into t_r values ('rem31a', public.concluir_remocao_objeto_sac((select id from public.sac_objetos_a_remover where caminho = pg_temp.caminho(pg_temp.ev(1601, 11))), 'w-rem', true));
insert into t_r values ('rem31b', public.concluir_remocao_objeto_sac((select id from public.sac_objetos_a_remover where caminho = pg_temp.caminho(pg_temp.ev(1602, 22))), 'w-rem', false));
select ok(pg_temp.r('rem31a') = 'removido' and pg_temp.r('rem31b') = 'adiado'
          and not exists (select 1 from public.sac_objetos_a_remover where caminho = pg_temp.caminho(pg_temp.ev(1601, 11)))
          and (select disponivel_em from public.sac_objetos_a_remover where caminho = pg_temp.caminho(pg_temp.ev(1602, 22))) > now(),
          '31. removido sai da fila; falha do Storage adia');

-- Cascata: a conversa some, a foto limpa vai junto e a cópia entra na fila.
delete from public.sac_objetos_a_remover where caminho = pg_temp.caminho(pg_temp.ev(1602, 23));
insert into t_claim (evidencia_id) values ((pg_temp.ev(1602, 23)).id);
delete from public.chatwoot_conversations where id_local = pg_temp.conversa('ed000000-0000-4000-8000-0000000000c1', 60);
select ok(not exists (select 1 from public.sac_evidencias where organizacao_id = 'ed000000-0000-4000-8000-00000000000a')
          and exists (select 1 from public.sac_objetos_a_remover
                       where caminho = 'ed000000-0000-4000-8000-00000000000a/' || (select evidencia_id from t_claim where tentativas is null)::text || '.webp'),
          '32. conversa removida: evidências em cascata e a cópia limpa na fila de remoção');

select * from finish();
rollback;
