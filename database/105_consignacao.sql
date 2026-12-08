-- Consignação: a mercadoria sai do estoque para uma loja parceira, mas o
-- dinheiro só entra quando a loja paga — em partes, ao longo do tempo.
--
-- Por isso a remessa NÃO é um pedido: um pedido nasce com título a receber, e
-- o financeiro conta título aberto como movimentação. Aqui:
--   * remessa  → baixa o estoque, nada no financeiro;
--   * pagamento → título 'receber' já 'pago', na data em que o dinheiro entrou;
--   * conferência → alguém conta o que sobrou na loja; vendido = enviado −
--     devolvido − na loja (a loja não precisa informar sabor por sabor);
--   * devolução → o que voltou entra de novo no estoque.
--
-- O saldo do Bling é a fonte do estoque (webhook/sync regravam o espelho), então
-- a rota lança a saída e a devolução também no Bling (`POST /estoques`, 'S'/'E')
-- e registra aqui o desfecho de cada lançamento. Uma escrita indeterminada não é
-- repetida sozinha: fica marcada para a pessoa conferir no Bling.
--
-- Expand-only. Navegador não lê nem escreve direto: tudo passa pela API, com a
-- organização verificada no servidor, e pela função abaixo (service_role).

create table public.consignacoes (
  id uuid primary key default gen_random_uuid(),
  organizacao_id uuid not null references public.organizacoes(id),
  numero integer not null check (numero > 0),
  cliente_id uuid not null references public.clientes(id),
  situacao text not null default 'aberta' check (situacao in ('aberta','encerrada')),
  observacao text check (observacao is null or length(observacao) <= 500),
  prazo_acerto date,
  user_id uuid not null references auth.users(id),
  criado_em timestamptz not null default now(),
  encerrada_em timestamptz,
  unique (organizacao_id, numero)
);
create index consignacoes_org_situacao on public.consignacoes(organizacao_id, situacao, criado_em desc);
create index consignacoes_cliente on public.consignacoes(cliente_id);

create table public.consignacao_itens (
  id uuid primary key default gen_random_uuid(),
  organizacao_id uuid not null references public.organizacoes(id),
  consignacao_id uuid not null references public.consignacoes(id),
  produto_id uuid not null references public.produtos(id),
  quantidade_enviada integer not null check (quantidade_enviada > 0),
  quantidade_devolvida integer not null default 0 check (quantidade_devolvida >= 0),
  quantidade_vendida integer not null default 0 check (quantidade_vendida >= 0),
  preco_unitario numeric(12,2) not null check (preco_unitario >= 0),
  bling_saida text not null default 'pendente'
    check (bling_saida in ('pendente','lancado','indeterminado','falhou')),
  check (quantidade_devolvida + quantidade_vendida <= quantidade_enviada),
  unique (consignacao_id, produto_id)
);
create index consignacao_itens_org on public.consignacao_itens(organizacao_id, consignacao_id);
create index consignacao_itens_produto on public.consignacao_itens(produto_id);

-- Pagamentos, conferências, devoluções e encerramento: o histórico da remessa.
-- `itens` guarda o detalhe por item (e, na devolução, o desfecho no Bling).
create table public.consignacao_eventos (
  id uuid primary key default gen_random_uuid(),
  organizacao_id uuid not null references public.organizacoes(id),
  consignacao_id uuid not null references public.consignacoes(id),
  tipo text not null check (tipo in ('pagamento','conferencia','devolucao','encerramento')),
  data date not null,
  valor numeric(12,2) check (valor is null or valor > 0),
  forma_pagamento text check (forma_pagamento is null or length(forma_pagamento) <= 60),
  observacao text check (observacao is null or length(observacao) <= 500),
  itens jsonb not null default '[]'::jsonb check (jsonb_typeof(itens) = 'array'),
  titulo_id uuid references public.titulos_financeiros(id),
  user_id uuid not null references auth.users(id),
  criado_em timestamptz not null default now(),
  check ((tipo = 'pagamento') = (valor is not null))
);
create index consignacao_eventos_org on public.consignacao_eventos(organizacao_id, consignacao_id, criado_em);
create index consignacao_eventos_titulo on public.consignacao_eventos(titulo_id);

alter table public.titulos_financeiros
  add column if not exists consignacao_id uuid references public.consignacoes(id);
create index if not exists idx_titulos_financeiros_consignacao
  on public.titulos_financeiros(consignacao_id) where consignacao_id is not null;
comment on column public.titulos_financeiros.consignacao_id is
  'Pagamento de uma remessa em consignação: nasce pago, na data em que o dinheiro entrou.';

alter table public.consignacoes enable row level security;
alter table public.consignacao_itens enable row level security;
alter table public.consignacao_eventos enable row level security;
revoke all on public.consignacoes, public.consignacao_itens, public.consignacao_eventos
  from public, anon, authenticated;
grant select, insert, update on public.consignacoes, public.consignacao_itens, public.consignacao_eventos
  to service_role;

-- Valor que ainda pode ser cobrado: mercadoria que saiu e não voltou, menos o já pago.
create function public.consignacao_saldo_maximo(p_consignacao uuid)
returns numeric language sql stable set search_path = '' as $$
  select coalesce((select sum((i.quantidade_enviada - i.quantidade_devolvida) * i.preco_unitario)
                     from public.consignacao_itens i where i.consignacao_id = p_consignacao), 0)
       - coalesce((select sum(e.valor) from public.consignacao_eventos e
                     where e.consignacao_id = p_consignacao and e.tipo = 'pagamento'), 0)
$$;
revoke all on function public.consignacao_saldo_maximo(uuid) from public, anon, authenticated;
grant execute on function public.consignacao_saldo_maximo(uuid) to service_role;

create function public.consignacao_operar(
  p_org uuid, p_ator uuid, p_operacao text, p_consignacao uuid default null, p_dados jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v public.consignacoes;
  v_item jsonb;
  v_linha public.consignacao_itens;
  v_produto public.produtos;
  v_quantidade integer;
  v_resultado jsonb := '[]'::jsonb;
  v_evento uuid;
  v_titulo uuid;
  v_valor numeric(12,2);
  v_data date;
  v_cliente text;
  v_origem text[];
begin
  perform 1 from public.organizacoes o where o.id = p_org and o.status = 'active';
  if not found then raise exception 'Organização indisponível.' using errcode = '42501'; end if;
  if p_ator is null then raise exception 'Ator obrigatório.' using errcode = '22023'; end if;
  v_data := coalesce(nullif(p_dados->>'data','')::date, (now() at time zone 'America/Sao_Paulo')::date);

  if p_operacao = 'criar' then
    if jsonb_typeof(p_dados->'itens') is distinct from 'array'
      or jsonb_array_length(p_dados->'itens') not between 1 and 100 then
      raise exception 'A remessa precisa de 1 a 100 itens.' using errcode = '22023';
    end if;
    if (select count(distinct x->>'produtoId') from jsonb_array_elements(p_dados->'itens') x)
       <> jsonb_array_length(p_dados->'itens') then
      raise exception 'Produto repetido na remessa.' using errcode = '22023';
    end if;
    perform 1 from public.clientes c where c.id = (p_dados->>'clienteId')::uuid and c.organizacao_id = p_org
      and c.excluido_no_bling_em is null and c.exclusao_pendente_desde is null;
    if not found then raise exception 'Cliente fora da organização.' using errcode = 'P0002'; end if;

    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_org::text, 105));
    insert into public.consignacoes (organizacao_id, numero, cliente_id, observacao, prazo_acerto, user_id)
    values (p_org,
            coalesce((select max(c.numero) from public.consignacoes c where c.organizacao_id = p_org), 0) + 1,
            (p_dados->>'clienteId')::uuid, nullif(p_dados->>'observacao',''),
            nullif(p_dados->>'prazoAcerto','')::date, p_ator)
    returning * into v;

    for v_item in select value from jsonb_array_elements(p_dados->'itens') loop
      v_quantidade := (v_item->>'quantidade')::integer;
      if v_quantidade is null or v_quantidade <= 0 or (v_item->>'precoUnitario')::numeric < 0 then
        raise exception 'Quantidade ou preço inválido.' using errcode = '22023';
      end if;
      update public.produtos p set estoque = p.estoque - v_quantidade
        where p.id = (v_item->>'produtoId')::uuid and p.organizacao_id = p_org and p.situacao = 'ativo'
          and p.bling_id is not null and p.estoque - coalesce(p.estoque_reservado, 0) >= v_quantidade
        returning * into v_produto;
      if not found then
        perform 1 from public.produtos p where p.id = (v_item->>'produtoId')::uuid and p.organizacao_id = p_org
          and p.situacao = 'ativo' and p.bling_id is not null;
        if found then raise exception 'Estoque insuficiente para o produto.' using errcode = '23514'; end if;
        raise exception 'Produto fora da organização ou inativo.' using errcode = 'P0002';
      end if;
      insert into public.movimentacao_estoque (user_id, organizacao_id, produto_id, tipo, origem, quantidade)
        values (p_ator, p_org, v_produto.id, 'SAIDA', 'CONSIGNACAO_REMESSA', v_quantidade);
      insert into public.consignacao_itens (organizacao_id, consignacao_id, produto_id, quantidade_enviada, preco_unitario)
        values (p_org, v.id, v_produto.id, v_quantidade, round((v_item->>'precoUnitario')::numeric, 2))
        returning * into v_linha;
      v_resultado := v_resultado || jsonb_build_array(jsonb_build_object(
        'itemId', v_linha.id, 'blingId', v_produto.bling_id, 'quantidade', v_quantidade));
    end loop;
    return jsonb_build_object('id', v.id, 'numero', v.numero, 'itens', v_resultado);
  end if;

  select * into v from public.consignacoes c where c.id = p_consignacao and c.organizacao_id = p_org for update;
  if not found then raise exception 'Remessa não encontrada.' using errcode = 'P0002'; end if;

  -- Desfecho de um lançamento no Bling: a saída de um item, ou um item de uma devolução.
  -- Com `conferido`, é a pessoa dizendo o que viu no Bling sobre um lançamento
  -- indeterminado: entrou (lancado) ou não entrou (falhou, e pode ser reenviado).
  if p_operacao = 'registrar_bling' then
    if p_dados->>'conferido' = 'true' then
      if p_dados->>'estado' not in ('lancado','falhou') then
        raise exception 'Estado inválido.' using errcode = '22023';
      end if;
      v_origem := array['indeterminado'];
    else
      if p_dados->>'estado' not in ('lancado','indeterminado','falhou') then
        raise exception 'Estado inválido.' using errcode = '22023';
      end if;
      v_origem := array['pendente','falhou'];
    end if;
    if nullif(p_dados->>'eventoId','') is null then
      update public.consignacao_itens i set bling_saida = p_dados->>'estado'
        where i.id = (p_dados->>'itemId')::uuid and i.consignacao_id = v.id and i.bling_saida = any(v_origem);
    else
      update public.consignacao_eventos e set itens = (
          select jsonb_agg(case when x->>'itemId' = p_dados->>'itemId' and x->>'bling' = any(v_origem)
                                then x || jsonb_build_object('bling', p_dados->>'estado') else x end order by n)
          from jsonb_array_elements(e.itens) with ordinality t(x, n))
        where e.id = (p_dados->>'eventoId')::uuid and e.consignacao_id = v.id and e.tipo = 'devolucao'
          and exists (select 1 from jsonb_array_elements(e.itens) y
                      where y->>'itemId' = p_dados->>'itemId' and y->>'bling' = any(v_origem));
    end if;
    if not found then raise exception 'Lançamento não está nesse estado.' using errcode = '22023'; end if;
    return 'null'::jsonb;
  end if;

  if v.situacao <> 'aberta' then raise exception 'A remessa já foi encerrada.' using errcode = '22023'; end if;

  if p_operacao = 'pagamento' then
    v_valor := round((p_dados->>'valor')::numeric, 2);
    if v_valor is null or v_valor <= 0 then raise exception 'Valor inválido.' using errcode = '22023'; end if;
    if v_valor > public.consignacao_saldo_maximo(v.id) + 0.005 then
      raise exception 'O valor passa do que ainda está em aberto nesta remessa.' using errcode = '22023';
    end if;
    select c.nome into v_cliente from public.clientes c where c.id = v.cliente_id;
    insert into public.titulos_financeiros (user_id, organizacao_id, consignacao_id, tipo, situacao, valor,
                                            data_vencimento, data_pagamento, descricao)
      values (p_ator, p_org, v.id, 'receber', 'pago', v_valor, v_data, v_data,
              'Consignação #' || v.numero || ' — ' || coalesce(v_cliente, 'loja'))
      returning id into v_titulo;
    insert into public.consignacao_eventos (organizacao_id, consignacao_id, tipo, data, valor, forma_pagamento,
                                            observacao, titulo_id, user_id)
      values (p_org, v.id, 'pagamento', v_data, v_valor, nullif(p_dados->>'formaPagamento',''),
              nullif(p_dados->>'observacao',''), v_titulo, p_ator)
      returning id into v_evento;
    return jsonb_build_object('eventoId', v_evento, 'tituloId', v_titulo);
  end if;

  if p_operacao in ('conferencia','devolucao') then
    if jsonb_typeof(p_dados->'itens') is distinct from 'array' or jsonb_array_length(p_dados->'itens') = 0 then
      raise exception 'Informe ao menos um item.' using errcode = '22023';
    end if;
    for v_item in select value from jsonb_array_elements(p_dados->'itens') loop
      select * into v_linha from public.consignacao_itens i
        where i.id = (v_item->>'itemId')::uuid and i.consignacao_id = v.id for update;
      if not found then raise exception 'Item fora da remessa.' using errcode = 'P0002'; end if;
      v_quantidade := (v_item->>'quantidade')::integer;
      if p_operacao = 'conferencia' then
        -- `quantidade` = o que ainda está na loja; o resto do que não voltou foi vendido.
        if v_quantidade is null or v_quantidade < 0
          or v_quantidade > v_linha.quantidade_enviada - v_linha.quantidade_devolvida then
          raise exception 'Quantidade na loja inválida.' using errcode = '22023';
        end if;
        update public.consignacao_itens i
          set quantidade_vendida = v_linha.quantidade_enviada - v_linha.quantidade_devolvida - v_quantidade
          where i.id = v_linha.id;
        v_resultado := v_resultado || jsonb_build_array(jsonb_build_object('itemId', v_linha.id,
          'naLoja', v_quantidade, 'vendidaAntes', v_linha.quantidade_vendida,
          'vendidaDepois', v_linha.quantidade_enviada - v_linha.quantidade_devolvida - v_quantidade));
      else
        if v_quantidade is null or v_quantidade <= 0 or v_quantidade >
           v_linha.quantidade_enviada - v_linha.quantidade_devolvida - v_linha.quantidade_vendida then
          raise exception 'Devolução maior que o que está na loja.' using errcode = '22023';
        end if;
        update public.consignacao_itens i set quantidade_devolvida = i.quantidade_devolvida + v_quantidade
          where i.id = v_linha.id;
        update public.produtos p set estoque = p.estoque + v_quantidade
          where p.id = v_linha.produto_id and p.organizacao_id = p_org
          returning * into v_produto;
        insert into public.movimentacao_estoque (user_id, organizacao_id, produto_id, tipo, origem, quantidade)
          values (p_ator, p_org, v_linha.produto_id, 'ENTRADA', 'CONSIGNACAO_DEVOLUCAO', v_quantidade);
        v_resultado := v_resultado || jsonb_build_array(jsonb_build_object('itemId', v_linha.id,
          'quantidade', v_quantidade, 'blingId', v_produto.bling_id, 'bling', 'pendente'));
      end if;
    end loop;
    if (select count(distinct x->>'itemId') from jsonb_array_elements(v_resultado) x) <> jsonb_array_length(v_resultado) then
      raise exception 'Item repetido.' using errcode = '22023';
    end if;
    insert into public.consignacao_eventos (organizacao_id, consignacao_id, tipo, data, observacao, itens, user_id)
      values (p_org, v.id, p_operacao, v_data, nullif(p_dados->>'observacao',''), v_resultado, p_ator)
      returning id into v_evento;
    return jsonb_build_object('eventoId', v_evento, 'itens', v_resultado);
  end if;

  if p_operacao = 'encerrar' then
    if exists (select 1 from public.consignacao_itens i where i.consignacao_id = v.id
               and i.quantidade_enviada > i.quantidade_devolvida + i.quantidade_vendida) then
      raise exception 'Ainda há mercadoria na loja: confira ou registre a devolução antes.' using errcode = '22023';
    end if;
    if (select coalesce(sum(i.quantidade_vendida * i.preco_unitario), 0) from public.consignacao_itens i
          where i.consignacao_id = v.id)
       - coalesce((select sum(e.valor) from public.consignacao_eventos e
                     where e.consignacao_id = v.id and e.tipo = 'pagamento'), 0) > 0.005 then
      raise exception 'Ainda há valor vendido a receber nesta remessa.' using errcode = '22023';
    end if;
    update public.consignacoes c set situacao = 'encerrada', encerrada_em = now() where c.id = v.id;
    insert into public.consignacao_eventos (organizacao_id, consignacao_id, tipo, data, observacao, user_id)
      values (p_org, v.id, 'encerramento', v_data, nullif(p_dados->>'observacao',''), p_ator);
    return 'null'::jsonb;
  end if;

  raise exception 'Operação inválida.' using errcode = '22023';
end
$$;
revoke all on function public.consignacao_operar(uuid, uuid, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.consignacao_operar(uuid, uuid, text, uuid, jsonb) to service_role;
