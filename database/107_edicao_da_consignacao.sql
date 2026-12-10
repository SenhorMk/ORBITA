-- Edição antes do primeiro pagamento e reserva de tentativas de estoque.
-- A RPC pública conserva a assinatura. O corpo anterior fica privado para
-- reutilizar pagamento/conferência/devolução sem reescrever o histórico 105.
alter table public.consignacoes add column revisao integer not null default 0 check (revisao >= 0);
alter table public.consignacao_itens
  add column bling_tentativa uuid,
  add column bling_tentativa_em timestamptz,
  add column bling_deposito_id bigint check (bling_deposito_id > 0),
  add column bling_falha text;
-- Quantidade zero conserva o item e seus vínculos no histórico ao removê-lo.
alter table public.consignacao_itens drop constraint consignacao_itens_quantidade_enviada_check;
alter table public.consignacao_itens add constraint consignacao_itens_quantidade_enviada_check check (quantidade_enviada >= 0);
alter table public.consignacao_eventos add column detalhes jsonb not null default '{}'::jsonb;
alter table public.consignacao_eventos drop constraint consignacao_eventos_tipo_check;
alter table public.consignacao_eventos add constraint consignacao_eventos_tipo_check
  check (tipo in ('pagamento','conferencia','devolucao','encerramento','edicao'));

-- O serviço anterior podia enviar HTTP e perder o registro do resultado.
-- Na transição, nenhuma pendência legada é prova suficiente para reenviar.
update public.consignacao_itens set bling_saida='indeterminado',bling_tentativa_em=clock_timestamp()
 where bling_saida in ('pendente','falhou');
update public.consignacao_eventos e set itens=(select jsonb_agg(
 case when item->>'bling' in ('pendente','falhou') then item || jsonb_build_object('bling','indeterminado','tentativaEm',clock_timestamp()) else item end order by n)
 from jsonb_array_elements(e.itens) with ordinality t(item,n))
 where e.tipo='devolucao' and exists(select 1 from jsonb_array_elements(e.itens) item where item->>'bling' in ('pendente','falhou'));

alter function public.consignacao_operar(uuid,uuid,text,uuid,jsonb) rename to consignacao_operar_base_105;
revoke all on function public.consignacao_operar_base_105(uuid,uuid,text,uuid,jsonb) from public,anon,authenticated,service_role;

create function public.consignacao_operar(
  p_org uuid, p_ator uuid, p_operacao text, p_consignacao uuid default null, p_dados jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v public.consignacoes;
  i public.consignacao_itens;
  p public.produtos;
  e public.consignacao_eventos;
  x jsonb;
  anterior jsonb;
  depois jsonb;
  movimentos jsonb := '[]';
  saidas jsonb := '[]';
  quantidade integer;
  diferenca integer;
  preco numeric(12,2);
  evento uuid := gen_random_uuid();
  tentativa uuid;
  deposito bigint;
  estado text;
  resultado jsonb;
  mudou_quantidades boolean;
begin
  -- Fencing da versão anterior: ela nunca pode produzir novos efeitos locais
  -- nem reservar/repetir saídas após a migração, mesmo durante o rollout.
  if p_dados->>'protocolo' is distinct from '2' then
    raise exception 'A consignação está sendo atualizada. Recarregue a página após a atualização.' using errcode='P0001';
  end if;
  if p_ator is null then raise exception 'Ator obrigatório.' using errcode='22023'; end if;
  perform 1 from public.organizacoes where id=p_org and status='active';
  if not found then raise exception 'Organização indisponível.' using errcode='42501'; end if;
  if p_operacao='criar' then
    return public.consignacao_operar_base_105(p_org,p_ator,p_operacao,p_consignacao,p_dados);
  end if;
  select * into v from public.consignacoes where id=p_consignacao and organizacao_id=p_org for update;
  if not found then raise exception 'Remessa não encontrada.' using errcode='P0002'; end if;

  if p_operacao='confirmar_deposito' then
    deposito := (p_dados->>'depositoId')::bigint;
    if deposito is null or deposito<=0 then raise exception 'Depósito inválido.' using errcode='22023'; end if;
    update public.consignacao_itens set bling_deposito_id=deposito
      where id=(p_dados->>'itemId')::uuid and consignacao_id=v.id and organizacao_id=p_org
        and bling_saida='lancado' and bling_deposito_id is null;
    if not found then raise exception 'Item não aguarda confirmação do depósito.' using errcode='P0001'; end if;
    return 'null';
  end if;

  if p_operacao in ('reivindicar_bling','registrar_bling') then
    select * into i from public.consignacao_itens
      where id=(p_dados->>'itemId')::uuid and consignacao_id=v.id and organizacao_id=p_org for update;
    if not found then raise exception 'Item fora da remessa.' using errcode='P0002'; end if;
    if nullif(p_dados->>'eventoId','') is null then
      x := jsonb_build_object('bling',i.bling_saida,'tentativa',i.bling_tentativa,'tentativaEm',i.bling_tentativa_em,
        'quantidade',i.quantidade_enviada,'operacao','S');
    else
      select * into e from public.consignacao_eventos where id=(p_dados->>'eventoId')::uuid
        and consignacao_id=v.id and organizacao_id=p_org and tipo in ('devolucao','edicao') for update;
      if not found then raise exception 'Lançamento fora da remessa.' using errcode='P0002'; end if;
      select item into x from jsonb_array_elements(e.itens) item where item->>'itemId'=i.id::text;
      if x is null then raise exception 'Lançamento fora da remessa.' using errcode='P0002'; end if;
    end if;
    if p_operacao='reivindicar_bling' then
      if x->>'bling' not in ('pendente','falhou') or (x->>'quantidade')::integer <= 0 then return 'null'; end if;
      select * into p from public.produtos where id=i.produto_id and organizacao_id=p_org;
      if not found or p.bling_id is null then raise exception 'Produto sem vínculo com o Bling.' using errcode='22023'; end if;
      deposito := coalesce((x->>'depositoId')::bigint,i.bling_deposito_id,
        case when i.bling_saida<>'lancado' then (p_dados->>'depositoId')::bigint end);
      if deposito is null then return jsonb_build_object('semDeposito',true); end if;
      if deposito<=0 then raise exception 'Depósito inválido.' using errcode='22023'; end if;
      update public.consignacao_itens set bling_deposito_id=deposito where id=i.id and bling_deposito_id is null;
      tentativa := gen_random_uuid();
      x := x || jsonb_build_object('bling','indeterminado','tentativa',tentativa,'tentativaEm',clock_timestamp(),'falha',null,'depositoId',deposito);
      resultado := jsonb_build_object('tentativa',tentativa,'blingId',coalesce(x->>'blingId',p.bling_id),
        'quantidade',(x->>'quantidade')::integer,'operacao',coalesce(x->>'operacao','E'),'depositoId',deposito);
    else
      estado := p_dados->>'estado';
      if estado is null or estado not in ('lancado','falhou','indeterminado') then
        raise exception 'Estado inválido.' using errcode='22023';
      end if;
      if x->>'bling' <> 'indeterminado' then
        raise exception 'Lançamento não está nesse estado.' using errcode='P0001';
      end if;
      if p_dados->>'conferido'='true' then
        if estado='indeterminado' then raise exception 'Estado inválido.' using errcode='22023'; end if;
        if (x->>'tentativaEm')::timestamptz > clock_timestamp()-interval '2 minutes' then
          raise exception 'O envio ainda pode estar em andamento. Aguarde dois minutos e confira no Bling.' using errcode='P0001';
        end if;
        x := x || jsonb_build_object('tentativa',null,'tentativaEm',null);
      elsif nullif(p_dados->>'tentativa','') is null or x->>'tentativa' is distinct from p_dados->>'tentativa' then
        raise exception 'Tentativa de envio não corresponde ao lançamento.' using errcode='P0001';
      end if;
      x := x || jsonb_build_object('bling',estado,'falha',case when estado='falhou' then left(p_dados->>'motivo',250) end);
      resultado := 'null';
    end if;
    if nullif(p_dados->>'eventoId','') is null then
      update public.consignacao_itens set bling_saida=x->>'bling',bling_tentativa=(x->>'tentativa')::uuid,
        bling_tentativa_em=(x->>'tentativaEm')::timestamptz,bling_falha=x->>'falha' where id=i.id;
    else
      update public.consignacao_eventos set itens=(select jsonb_agg(
        case when item->>'itemId'=i.id::text then x else item end order by n)
        from jsonb_array_elements(e.itens) with ordinality t(item,n)) where id=e.id;
    end if;
    return resultado;
  end if;

  if p_operacao='editar' then
    if v.situacao <> 'aberta' then raise exception 'A remessa já foi encerrada.' using errcode='P0001'; end if;
    if exists(select 1 from public.consignacao_eventos where consignacao_id=v.id and organizacao_id=p_org and tipo='pagamento') then
      raise exception 'A consignação já recebeu pagamento e não pode mais ser editada.' using errcode='P0001';
    end if;
    if (p_dados->>'revisao')::integer is distinct from v.revisao then
      raise exception 'A consignação mudou. Atualize a lista e abra a edição novamente.' using errcode='P0001';
    end if;
    if jsonb_typeof(p_dados->'itens') is distinct from 'array' then
      raise exception 'Informe os itens da remessa.' using errcode='22023';
    end if;
    if jsonb_array_length(p_dados->'itens') not between 1 and 100 then
      raise exception 'A remessa precisa de 1 a 100 itens.' using errcode='22023';
    end if;
    if (select count(distinct item->>'produtoId') from jsonb_array_elements(p_dados->'itens') item)
      <> jsonb_array_length(p_dados->'itens') then raise exception 'Produto repetido na remessa.' using errcode='22023'; end if;
    perform 1 from public.clientes where id=(p_dados->>'clienteId')::uuid and organizacao_id=p_org
      and excluido_no_bling_em is null and exclusao_pendente_desde is null;
    if not found then raise exception 'Cliente fora da organização.' using errcode='P0002'; end if;

    select exists(
      select 1 from (select * from public.consignacao_itens where consignacao_id=v.id) ci full join jsonb_array_elements(p_dados->'itens') item
        on ci.produto_id=(item->>'produtoId')::uuid and ci.consignacao_id=v.id
      where (ci.consignacao_id=v.id or ci.id is null)
        and coalesce(ci.quantidade_enviada,0) <> coalesce((item->>'quantidade')::integer,0)
    ) into mudou_quantidades;
    if mudou_quantidades and (
      exists(select 1 from public.consignacao_itens where consignacao_id=v.id and bling_saida='indeterminado')
      or exists(select 1 from public.consignacao_itens where consignacao_id=v.id and quantidade_enviada>0 and bling_saida='lancado' and bling_deposito_id is null)
      or exists(select 1 from public.consignacao_eventos ce cross join jsonb_array_elements(ce.itens) item
        where ce.consignacao_id=v.id and ce.tipo in ('edicao','devolucao') and item->>'bling' <> 'lancado')
    ) then raise exception 'Confira ou reenvie os ajustes pendentes no Bling antes de alterar quantidades.' using errcode='P0001'; end if;

    select jsonb_build_object('clienteId',v.cliente_id,'prazoAcerto',v.prazo_acerto,'observacao',v.observacao,
      'itens',coalesce(jsonb_agg(to_jsonb(ci) order by ci.produto_id) filter(where ci.id is not null),'[]'))
      into anterior from public.consignacao_itens ci where ci.consignacao_id=v.id;
    -- Ordem estável dos produtos reduz disputas/deadlocks entre remessas.
    for x in
      select jsonb_build_object('produtoId',coalesce(ci.produto_id,(item->>'produtoId')::uuid),
        'quantidade',coalesce((item->>'quantidade')::integer,0),'precoUnitario',coalesce((item->>'precoUnitario')::numeric,ci.preco_unitario))
      from (select * from public.consignacao_itens where consignacao_id=v.id) ci
      full join jsonb_array_elements(p_dados->'itens') item on ci.produto_id=(item->>'produtoId')::uuid
      order by coalesce(ci.produto_id,(item->>'produtoId')::uuid)
    loop
      quantidade := (x->>'quantidade')::integer;
      preco := round((x->>'precoUnitario')::numeric,2);
      if quantidade is null or quantidade < 0 or quantidade > 100000 or preco is null or preco < 0 or preco > 1000000 then
        raise exception 'Quantidade ou preço inválido.' using errcode='22023';
      end if;
      -- Zero só é aceito para um item omitido (remoção), não no corpo recebido.
      if exists(select 1 from jsonb_array_elements(p_dados->'itens') item where item->>'produtoId'=x->>'produtoId' and (item->>'quantidade')::integer<=0) then
        raise exception 'Quantidade inválida.' using errcode='22023';
      end if;
      select * into i from public.consignacao_itens where consignacao_id=v.id and produto_id=(x->>'produtoId')::uuid;
      if quantidade < coalesce(i.quantidade_vendida,0)+coalesce(i.quantidade_devolvida,0) then
        raise exception 'A quantidade não pode ser menor que o já vendido e devolvido. Confira a remessa antes.' using errcode='P0001';
      end if;
      diferenca := quantidade-coalesce(i.quantidade_enviada,0);
      select * into p from public.produtos where id=(x->>'produtoId')::uuid and organizacao_id=p_org for update;
      if not found then raise exception 'Produto fora da organização.' using errcode='P0002'; end if;
      if diferenca>0 and (p.situacao<>'ativo' or p.bling_id is null or exists(
        select 1 from public.produtos_excluidos_no_bling t where t.organizacao_id=p_org and t.bling_id=p.bling_id)) then
        raise exception 'Produto inativo ou sem vínculo com o Bling.' using errcode='22023';
      end if;
      if diferenca>0 and p.estoque-coalesce(p.estoque_reservado,0)<diferenca then
        raise exception 'Estoque insuficiente para o produto.' using errcode='23514';
      end if;
      if diferenca<>0 then
        update public.produtos set estoque=estoque-diferenca where id=p.id and organizacao_id=p_org;
        insert into public.movimentacao_estoque(user_id,organizacao_id,produto_id,tipo,origem,quantidade)
          values(p_ator,p_org,p.id,case when diferenca>0 then 'SAIDA' else 'ENTRADA' end,'CONSIGNACAO_EDICAO',abs(diferenca));
      end if;
      if i.id is null then
        insert into public.consignacao_itens(organizacao_id,consignacao_id,produto_id,quantidade_enviada,preco_unitario)
          values(p_org,v.id,p.id,quantidade,preco) returning * into i;
      else
        update public.consignacao_itens set quantidade_enviada=quantidade,preco_unitario=preco
          where id=i.id;
      end if;
      if diferenca<>0 then
        if i.bling_saida='lancado' then
          movimentos := movimentos || jsonb_build_array(jsonb_build_object('itemId',i.id,'blingId',p.bling_id,
            'quantidade',abs(diferenca),'operacao',case when diferenca>0 then 'S' else 'E' end,'bling','pendente','depositoId',i.bling_deposito_id));
        elsif quantidade>0 then
          saidas := saidas || jsonb_build_array(jsonb_build_object('itemId',i.id,'eventoId',null,'blingId',p.bling_id,'quantidade',quantidade));
        end if;
      end if;
    end loop;
    update public.consignacoes set cliente_id=(p_dados->>'clienteId')::uuid,
      prazo_acerto=nullif(p_dados->>'prazoAcerto','')::date,observacao=nullif(p_dados->>'observacao',''),revisao=revisao+1 where id=v.id;
    select jsonb_build_object('clienteId',c.cliente_id,'prazoAcerto',c.prazo_acerto,'observacao',c.observacao,
      'itens',(select jsonb_agg(to_jsonb(ci) order by ci.produto_id) from public.consignacao_itens ci where ci.consignacao_id=v.id))
      into depois from public.consignacoes c where c.id=v.id;
    insert into public.consignacao_eventos(id,organizacao_id,consignacao_id,tipo,data,observacao,itens,detalhes,user_id)
      values(evento,p_org,v.id,'edicao',(now() at time zone 'America/Sao_Paulo')::date,'Consignação editada antes do primeiro recebimento.',
        movimentos,jsonb_build_object('antes',anterior,'depois',depois),p_ator);
    select saidas || coalesce(jsonb_agg(item || jsonb_build_object('eventoId',evento)),'[]') into saidas
      from jsonb_array_elements(movimentos) item;
    return jsonb_build_object('numero',v.numero,'itens',saidas);
  end if;

  resultado := public.consignacao_operar_base_105(p_org,p_ator,p_operacao,p_consignacao,p_dados);
  update public.consignacoes set revisao=revisao+1 where id=v.id;
  return resultado;
end $$;
revoke all on function public.consignacao_operar(uuid,uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.consignacao_operar(uuid,uuid,text,uuid,jsonb) to service_role;
