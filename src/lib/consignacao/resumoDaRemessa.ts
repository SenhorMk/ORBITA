/**
 * Números de uma remessa em consignação, iguais na API e na tela.
 *
 * - na loja   = enviado − devolvido − vendido (vendido vem da última conferência);
 * - vendido   = vendido × preço de atacado;
 * - a receber = vendido − pagamentos (o que a loja já deve pelo que vendeu);
 * - em aberto = (enviado − devolvido) × preço − pagamentos (teto do que ainda
 *   pode ser cobrado, se tudo o que está na loja for vendido).
 */
export interface ItemDaRemessa {
  readonly id: string;
  readonly produtoId: string;
  readonly nome: string;
  readonly codigo: string | null;
  readonly enviada: number;
  readonly devolvida: number;
  readonly vendida: number;
  readonly precoUnitario: number;
  readonly blingSaida: 'pendente' | 'lancado' | 'indeterminado' | 'falhou';
  readonly blingFalha?: string | null;
  readonly blingDepositoId?: number | null;
}

export interface EventoDaRemessa {
  readonly id: string;
  readonly tipo: 'pagamento' | 'conferencia' | 'devolucao' | 'encerramento' | 'edicao';
  readonly data: string;
  readonly valor: number | null;
  readonly formaPagamento: string | null;
  readonly observacao: string | null;
  readonly itens: ReadonlyArray<{ readonly itemId: string; readonly quantidade?: number; readonly naLoja?: number; readonly bling?: string; readonly falha?: string | null; readonly operacao?: string }>;
  readonly criadoEm: string;
}

export interface Remessa {
  readonly id: string;
  readonly numero: number;
  readonly revisao?: number;
  readonly situacao: 'aberta' | 'encerrada';
  readonly cliente: { readonly id: string; readonly nome: string };
  readonly observacao: string | null;
  readonly prazoAcerto: string | null;
  readonly criadoEm: string;
  readonly itens: readonly ItemDaRemessa[];
  readonly eventos: readonly EventoDaRemessa[];
}

export interface ResumoDaRemessa {
  readonly pecasNaLoja: number;
  readonly valorEnviado: number;
  readonly valorNaLoja: number;
  readonly valorVendido: number;
  readonly recebido: number;
  readonly aReceber: number;
  readonly emAberto: number;
  /** Lançamentos no Bling que não foram confirmados (pendente, falhou ou indeterminado). */
  readonly pendenciasNoBling: number;
  readonly indeterminadosNoBling: number;
  readonly ultimaConferencia: string | null;
  readonly vencida: boolean;
}

const centavos = (valor: number) => Math.round(valor * 100) / 100;

export function integracaoBloqueada(remessa: Remessa): boolean {
  return remessa.itens.some(i => i.enviada > 0 && i.blingSaida !== 'lancado')
    || remessa.eventos.some(e => (e.tipo === 'devolucao' || e.tipo === 'edicao') && e.itens.some(i => i.bling !== 'lancado'));
}

export function podeEditarRemessa(remessa: Remessa): boolean {
  return remessa.situacao === 'aberta' && !remessa.eventos.some(e => e.tipo === 'pagamento');
}

export function naLoja(item: ItemDaRemessa): number {
  return Math.max(0, item.enviada - item.devolvida - item.vendida);
}

export function resumirRemessa(remessa: Remessa, hoje: string): ResumoDaRemessa {
  let pecasNaLoja = 0, valorEnviado = 0, valorNaLoja = 0, valorVendido = 0, emAbertoBruto = 0;
  let pendencias = 0, indeterminados = 0;
  for (const item of remessa.itens) {
    pecasNaLoja += naLoja(item);
    valorEnviado += item.enviada * item.precoUnitario;
    valorNaLoja += naLoja(item) * item.precoUnitario;
    valorVendido += item.vendida * item.precoUnitario;
    emAbertoBruto += (item.enviada - item.devolvida) * item.precoUnitario;
    if (item.enviada > 0 && item.blingSaida !== 'lancado') pendencias += 1;
    if (item.enviada > 0 && item.blingSaida === 'indeterminado') indeterminados += 1;
  }
  let recebido = 0;
  let ultimaConferencia: string | null = null;
  for (const evento of remessa.eventos) {
    if (evento.tipo === 'pagamento') recebido += evento.valor ?? 0;
    if (evento.tipo === 'conferencia' && (ultimaConferencia === null || evento.data > ultimaConferencia)) ultimaConferencia = evento.data;
    if (evento.tipo === 'devolucao' || evento.tipo === 'edicao') {
      for (const item of evento.itens) {
        if (item.bling !== 'lancado') pendencias += 1;
        if (item.bling === 'indeterminado') indeterminados += 1;
      }
    }
  }
  return {
    pecasNaLoja,
    valorEnviado: centavos(valorEnviado),
    valorNaLoja: centavos(valorNaLoja),
    valorVendido: centavos(valorVendido),
    recebido: centavos(recebido),
    aReceber: centavos(Math.max(0, valorVendido - recebido)),
    emAberto: centavos(Math.max(0, emAbertoBruto - recebido)),
    pendenciasNoBling: pendencias,
    indeterminadosNoBling: indeterminados,
    ultimaConferencia,
    vencida: remessa.situacao === 'aberta' && remessa.prazoAcerto !== null && remessa.prazoAcerto < hoje,
  };
}
