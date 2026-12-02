/**
 * A frase que diz, de relance, **o que** foi feito: em qual produto, contato ou
 * pedido, e com que resultado. Antes a linha do histórico só tinha o título e,
 * nos detalhes, o código da ação e o UUID do registro.
 *
 * Só usa vocabulário fechado da metadata (`etapa`, `estado`, `campo`,
 * `quantidade`) e nomes lidos no escopo da organização. Texto livre da
 * metadata nunca vai para a tela.
 */

export interface EventoParaResumo {
  readonly acao: string;
  readonly recurso: string;
  readonly recursoId: string | null;
  readonly metadata: Record<string, unknown>;
}

/** Nomes lidos no escopo verificado, por `recursoId`. */
export interface AlvosLidos {
  readonly produtos: ReadonlyMap<string, string>;
  readonly contatos: ReadonlyMap<string, string>;
  readonly pedidos: ReadonlyMap<string, string>;
}

export const SEM_ALVOS: AlvosLidos = { produtos: new Map(), contatos: new Map(), pedidos: new Map() };

const RECURSOS_DE_CONTATO = new Set(['cliente', 'contato']);

/** Os `recursoId` que valem uma leitura de nome, separados por tabela. */
export function alvosParaLer(eventos: readonly EventoParaResumo[]) {
  const ids = (filtro: (e: EventoParaResumo) => boolean) =>
    [...new Set(eventos.filter(e => e.recursoId && filtro(e)).map(e => e.recursoId!))];
  return {
    produtos: ids(e => e.recurso === 'produto'),
    contatos: ids(e => RECURSOS_DE_CONTATO.has(e.recurso)),
    pedidos: ids(e => e.recurso === 'pedido'),
  };
}

const CAMPO: Readonly<Record<string, string>> = {
  estoque: 'Estoque', nome: 'Nome', descricao: 'Descrição curta', preco: 'Preço', situacao: 'Situação',
};
const ESTADO: Readonly<Record<string, string>> = {
  aplicado: 'alteração aplicada no Bling',
  recusado: 'o Bling recusou a alteração',
  alterado_apos_previa: 'não enviado, o produto mudou depois da prévia',
  indeterminado: 'resultado incerto, confira no Bling',
  nao_enviado: 'não enviado',
};

function texto(valor: unknown): string | null {
  return typeof valor === 'string' && valor ? valor : null;
}

function alvoDe(evento: EventoParaResumo, alvos: AlvosLidos): string | null {
  const id = evento.recursoId;
  if (!id) return null;
  if (evento.recurso === 'produto') return alvos.produtos.get(id) ?? null;
  if (RECURSOS_DE_CONTATO.has(evento.recurso)) return alvos.contatos.get(id) ?? null;
  if (evento.recurso === 'pedido') {
    const numero = alvos.pedidos.get(id);
    return numero ? 'pedido nº ' + numero : null;
  }
  return null;
}

function resumoDaEdicaoPeloAssistente(evento: EventoParaResumo, alvo: string | null): string | null {
  const { metadata } = evento;
  const etapa = texto(metadata.etapa);
  if (etapa === 'confirmada') {
    const n = typeof metadata.quantidade === 'number' ? metadata.quantidade : null;
    return n ? 'Confirmou alterações em ' + n + (n === 1 ? ' produto.' : ' produtos.') : 'Confirmou alterações em produtos.';
  }
  if (etapa === 'reconciliada_sem_reenvio') return 'Encerrou uma alteração interrompida, sem reenviar ao Bling.';
  if (etapa === 'resultado') {
    const campo = CAMPO[texto(metadata.campo) ?? ''] ?? 'Cadastro';
    const estado = ESTADO[texto(metadata.estado) ?? ''] ?? 'resultado registrado';
    return campo + ' de ' + (alvo ?? 'um produto que não existe mais') + ': ' + estado + '.';
  }
  return null;
}

const ROTULO_DO_ALVO: Readonly<Record<string, string>> = { produto: 'Produto', cliente: 'Contato', contato: 'Contato' };

export function resumoDaAtividade(evento: EventoParaResumo, alvos: AlvosLidos): string | null {
  const alvo = alvoDe(evento, alvos);
  if (evento.acao === 'catalog.assistant_product_edit') return resumoDaEdicaoPeloAssistente(evento, alvo);
  if (!alvo) return evento.acao === 'customer.contact_deleted' ? 'O contato não existe mais no ORBITA.' : null;
  if (evento.recurso === 'pedido') return alvo.charAt(0).toUpperCase() + alvo.slice(1) + '.';
  return (ROTULO_DO_ALVO[evento.recurso] ?? 'Registro') + ': ' + alvo + '.';
}
