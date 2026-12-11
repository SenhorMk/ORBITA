import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createLocalDatabaseClient } from './local-database-client.mjs';

/** Força disputa real entre pagamento, edição e reserva do envio ao Bling. */
export async function testarEdicaoDaConsignacao({ criar = () => createLocalDatabaseClient('consignacao-concurrency') } = {}) {
  const a = criar(), b = criar();
  let concorrente;
  try {
    await Promise.all([a.connect(), b.connect()]);
    for (const db of [a, b]) await db.query("set statement_timeout='8s'; set request.jwt.claim.role='service_role'");
    const [org, ator, cliente, produto] = Array.from({ length: 4 }, randomUUID);
    await a.query('insert into auth.users(id,email) values($1,$2)', [ator, `${ator}@consignacao.test`]);
    await a.query("insert into public.organizacoes(id,nome,slug,status) values($1::uuid,'Consignação',($1::uuid)::text,'active')", [org]);
    await a.query("insert into public.membros_organizacao(organizacao_id,user_id,papel) values($1,$2,'owner')", [org, ator]);
    await a.query("insert into public.clientes(id,organizacao_id,user_id,bling_id,nome) values($1,$2,$3,'901','Loja')", [cliente, org, ator]);
    await a.query("insert into public.produtos(id,organizacao_id,user_id,bling_id,nome,estoque,situacao) values($1,$2,$3,'901','Produto',30,'ativo')", [produto, org, ator]);
    const op = async (db, operacao, id, dados = {}) => (await db.query(
      'select public.consignacao_operar($1,$2,$3,$4,$5) valor', [org, ator, operacao, id, { ...dados, protocolo: '2' }],
    )).rows[0].valor;
    const pedido = (quantidade, revisao = 0) => ({ revisao, clienteId: cliente, itens: [{ produtoId: produto, quantidade, precoUnitario: 10 }] });
    const { confirmar, criarRemessa, esperarTrava, capturar, novoLancamento } = await prepararDisputa(a, b, op, pedido);
    const paga = await criarRemessa();
    await a.query('begin');
    await op(a, 'pagamento', paga, { valor: 1 });
    concorrente = capturar(op(b, 'editar', paga, pedido(4)));
    await esperarTrava();
    await a.query('commit');
    assert.equal((await concorrente).erro?.code, 'P0001', 'pagamento vence e a edição é recusada');
    assert.equal((await a.query('select quantidade_enviada from public.consignacao_itens where consignacao_id=$1', [paga])).rows[0].quantidade_enviada, 6);

    const editada = await criarRemessa();
    await a.query('begin');
    await op(a, 'editar', editada, pedido(4));
    concorrente = capturar(op(b, 'pagamento', editada, { valor: 50 }));
    await esperarTrava();
    await a.query('commit');
    assert.equal((await concorrente).erro?.code, 'P0001', 'pagamento aguarda a confirmação do ajuste de estoque');
    assert.equal((await a.query('select count(*)::int n from public.titulos_financeiros where consignacao_id=$1', [editada])).rows[0].n, 0);

    await confirmar(editada);
    const enviada = await criarRemessa(false);
    const itemId = (await a.query('select id from public.consignacao_itens where consignacao_id=$1', [enviada])).rows[0].id;
    await a.query('begin');
    const primeira = await op(a, 'reivindicar_bling', enviada, { itemId, depositoId: 5 });
    concorrente = capturar(op(b, 'reivindicar_bling', enviada, { itemId, depositoId: 8 }));
    await esperarTrava();
    await a.query('commit');
    assert.equal((await concorrente).erro?.code, 'P0001', 'somente uma tentativa recebe direito de enviar');
    await assert.rejects(op(a, 'editar', enviada, pedido(3)), { code: 'P0001' });
    await op(a, 'registrar_bling', enviada, { itemId, tentativa: primeira.tentativa, estado: 'lancado', lancamentoId: novoLancamento() });
    const ajuste = await op(a, 'editar', enviada, pedido(3));
    const reservada = await op(a, 'reivindicar_bling', enviada, { itemId, eventoId: ajuste.itens[0].eventoId, depositoId: 8 });
    assert.equal(reservada.depositoId, 5, 'depósito original prevalece sobre o depósito único atual');
    assert.equal(reservada.quantidade, 3);
    assert.equal(reservada.operacao, 'E');
    const corpoRepetido = { ...pedido(6), chave: randomUUID() };
    const antes = (await a.query('select estoque from public.produtos where id=$1', [produto])).rows[0].estoque;
    await a.query('begin');
    const original = await op(a, 'criar', null, corpoRepetido);
    concorrente = capturar(op(b, 'criar', null, corpoRepetido));
    await esperarTrava();
    await a.query('commit');
    assert.equal((await concorrente).valor?.id, original.id, 'repetição concorrente aponta para a mesma remessa');
    assert.equal((await a.query('select estoque from public.produtos where id=$1', [produto])).rows[0].estoque, antes - 6);
    console.log('[consignacao] pagamento/edição, reserva exclusiva, depósito e criação idempotente verificados com locks reais');
  } finally {
    await a.query('rollback').catch(() => {});
    await concorrente;
    await Promise.allSettled([a.end(), b.end()]);
  }
}

async function prepararDisputa(a, b, op, pedido) {
    let proximoLancamento = 700;
    const confirmar = async id => {
      const movimentos = (await a.query(`select id item_id,null::uuid evento_id from public.consignacao_itens
        where consignacao_id=$1 and bling_saida in ('pendente','falhou')
        union all select (i->>'itemId')::uuid,e.id from public.consignacao_eventos e cross join jsonb_array_elements(e.itens) i
        where e.consignacao_id=$1 and e.tipo in ('edicao','devolucao') and i->>'bling' in ('pendente','falhou')`, [id])).rows;
      for (const m of movimentos) {
        const t = await op(a, 'reivindicar_bling', id, { itemId: m.item_id, eventoId: m.evento_id, depositoId: 5 });
        await op(a, 'registrar_bling', id, { itemId: m.item_id, eventoId: m.evento_id, tentativa: t.tentativa, estado: 'lancado', lancamentoId: proximoLancamento++ });
      }
    };
    const criarRemessa = async (confirmada = true) => {
      const r = await op(a, 'criar', null, { ...pedido(6), chave: randomUUID() });
      if (confirmada) await confirmar(r.id);
      return r.id;
    };
    const { rows: [{ pid }] } = await b.query('select pg_backend_pid() pid');
    const esperarTrava = async () => {
      for (let n = 0; n < 100; n++) {
        await a.query('select pg_stat_clear_snapshot()');
        if ((await a.query('select wait_event_type from pg_stat_activity where pid=$1', [pid])).rows[0]?.wait_event_type === 'Lock') return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.fail('a operação concorrente não aguardou um lock real');
    };
    const capturar = promessa => promessa.then(valor => ({ valor }), erro => ({ erro }));

    return { confirmar, criarRemessa, esperarTrava, capturar, novoLancamento: () => proximoLancamento++ };
}

