-- Falhas de integração não permitem recebimentos nem conclusão. A identidade
-- da criação impede que perda da resposta gere outra remessa na repetição.
alter table public.consignacoes
  add column chave_criacao uuid,
  add column requisicao_criacao_sha256 text check (requisicao_criacao_sha256 ~ '^[0-9a-f]{64}$');
create unique index consignacoes_chave_criacao on public.consignacoes(organizacao_id,chave_criacao)
  where chave_criacao is not null;
alter table public.consignacao_itens add column bling_lancamento_id bigint check (bling_lancamento_id>0);

create function public.consignacao_pendencias_bling(p_org uuid,p_consignacao uuid)
returns jsonb language sql stable set search_path='' as $$
  with movimentos as (
    select bling_saida estado from public.consignacao_itens
      where organizacao_id=p_org and consignacao_id=p_consignacao and quantidade_enviada>0
    union all
    select item->>'bling' from public.consignacao_eventos e cross join jsonb_array_elements(e.itens) item
      where e.organizacao_id=p_org and e.consignacao_id=p_consignacao and e.tipo in ('edicao','devolucao')
  ) select jsonb_build_object('pendencias',count(*) filter(where estado is distinct from 'lancado'),
    'indeterminados',count(*) filter(where estado='indeterminado')) from movimentos
$$;
revoke all on function public.consignacao_pendencias_bling(uuid,uuid) from public,anon,authenticated,service_role;

alter function public.consignacao_operar(uuid,uuid,text,uuid,jsonb) rename to consignacao_operar_base_107;
revoke all on function public.consignacao_operar_base_107(uuid,uuid,text,uuid,jsonb) from public,anon,authenticated,service_role;

create function public.consignacao_operar(
 p_org uuid,p_ator uuid,p_operacao text,p_consignacao uuid default null,p_dados jsonb default '{}'
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 v public.consignacoes;
 estado jsonb;
 resultado jsonb;
 chave uuid;
 hash_requisicao text;
 lancamento bigint;
begin
 if p_ator is null then raise exception 'Ator obrigatório.' using errcode='22023'; end if;
 perform 1 from public.organizacoes where id=p_org and status='active';
 if not found then raise exception 'Organização indisponível.' using errcode='42501'; end if;
 if p_dados->>'protocolo' is distinct from '2' then raise exception 'Atualize a página antes de continuar.' using errcode='P0001'; end if;
 if p_operacao='confirmar_deposito' or (p_operacao='registrar_bling' and p_dados->>'conferido'='true') then
   raise exception 'A confirmação da integração depende de evidência do sistema. A operação está bloqueada.' using errcode='P0001';
 end if;
 if p_operacao='criar' then
   chave := nullif(p_dados->>'chave','')::uuid;
   if chave is null then raise exception 'Atualize a página antes de criar a consignação.' using errcode='22023'; end if;
   hash_requisicao := encode(extensions.digest((p_dados-'protocolo')::text,'sha256'),'hex');
   perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_org::text||':'||chave::text,108));
   select * into v from public.consignacoes where organizacao_id=p_org and chave_criacao=chave for update;
   if found then
     if v.requisicao_criacao_sha256 is distinct from hash_requisicao then
       raise exception 'Esta tentativa já está registrada. Abra a consignação existente antes de alterar os dados.' using errcode='P0001';
     end if;
     return jsonb_build_object('id',v.id,'numero',v.numero,'itens',(
       select coalesce(jsonb_agg(jsonb_build_object('itemId',i.id,'blingId',p.bling_id,'quantidade',i.quantidade_enviada) order by i.id),'[]')
       from public.consignacao_itens i join public.produtos p on p.id=i.produto_id and p.organizacao_id=p_org
       where i.organizacao_id=p_org and i.consignacao_id=v.id and i.quantidade_enviada>0));
   end if;
   resultado := public.consignacao_operar_base_107(p_org,p_ator,p_operacao,null,p_dados);
   update public.consignacoes set chave_criacao=chave,requisicao_criacao_sha256=hash_requisicao
     where id=(resultado->>'id')::uuid and organizacao_id=p_org;
   return resultado;
 end if;
 select * into v from public.consignacoes where id=p_consignacao and organizacao_id=p_org for update;
 if not found then raise exception 'Remessa não encontrada.' using errcode='P0002'; end if;
 estado := public.consignacao_pendencias_bling(p_org,v.id);
 if p_operacao='verificar_bling' then return estado; end if;
 if p_operacao in ('pagamento','conferencia','devolucao','encerrar') and (estado->>'pendencias')::integer>0 then
   raise exception 'Erro na integração com o Bling. A consignação não foi concluída e não pode receber esta operação.' using errcode='P0001';
 end if;
 if p_operacao='reivindicar_bling' and (estado->>'indeterminados')::integer>0 then
   raise exception 'Erro na integração com o Bling. Novo envio bloqueado para evitar duplicação.' using errcode='P0001';
 end if;
 if p_operacao='registrar_bling' and p_dados->>'estado'='lancado' then
   if coalesce(p_dados->>'lancamentoId','') !~ '^[1-9][0-9]*$' then
     raise exception 'O Bling não confirmou o identificador do lançamento.' using errcode='22023';
   end if;
   lancamento := (p_dados->>'lancamentoId')::bigint;
 end if;
 resultado := public.consignacao_operar_base_107(p_org,p_ator,p_operacao,p_consignacao,p_dados);
 if lancamento is not null then
   if nullif(p_dados->>'eventoId','') is null then
     update public.consignacao_itens set bling_lancamento_id=lancamento
       where id=(p_dados->>'itemId')::uuid and organizacao_id=p_org and consignacao_id=v.id;
   else
     update public.consignacao_eventos e set itens=(select jsonb_agg(
       case when item->>'itemId'=p_dados->>'itemId' then item||jsonb_build_object('lancamentoId',lancamento) else item end order by n)
       from jsonb_array_elements(e.itens) with ordinality t(item,n))
       where e.id=(p_dados->>'eventoId')::uuid and e.organizacao_id=p_org and e.consignacao_id=v.id;
   end if;
 end if;
 return resultado;
end $$;
revoke all on function public.consignacao_operar(uuid,uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.consignacao_operar(uuid,uuid,text,uuid,jsonb) to service_role;
