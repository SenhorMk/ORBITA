import { montarCatalogo, type ItemDoCatalogo, type LinhaDeProduto } from '../assistente/catalogo';
import { CONHECIMENTO_PORTAL_DO_HAUX } from '../assistente/conhecimento';

/**
 * Retrato do catálogo do Portal do Haux no ERP em 07/12/2026 (nome, categoria,
 * preço, saldo livre). A bateria roda contra ESTE retrato, nunca contra o ERP
 * vivo: o gabarito dos casos precisa de preços e estoques que não mudam.
 * As etiquetas são controle de insumo do lojista e entram como estão no ERP:
 * o bot precisa entender o que é cada item, sem filtro fixo escondendo nada.
 * Preço 0 no ERP vira "preço não cadastrado" (`montarCatalogo`).
 */
type Linha = readonly [nome: string, categoria: string | null, preco: number, saldo: number];

const LINHAS: readonly Linha[] = [
  ['Defumação Completa', 'Defumador', 20, 7],
  ['Defumador Líquido - Portal da Harmonia', 'Defumador', 39.99, 8],
  ['Defumador Líquido - Portal da Luz', 'Defumador', 39.9, 7],
  ['Defumador Líquido - Portal da Purificação', 'Defumador', 39.9, 7],
  ['Defumador Líquido - Portal do Guardião', 'Defumador', 39.9, 5],
  ['Rapé 15ml - Sabores Variados Nome - Artemísia', 'Rapé', 40, 0],
  ['Rapé 15ml - Sabores Variados Nome - Ayahuasca', 'Rapé', 40, 0],
  ['Rapé 15ml - Sabores Variados Nome - Caboclo Guerreiro', 'Rapé', 40, 1],
  ['Rapé 15ml - Sabores Variados Nome - Cacau', 'Rapé', 40, 0],
  ['Rapé 15ml - Sabores Variados Nome - Canela de Velho', 'Rapé', 40, 3],
  ['Rapé 15ml - Sabores Variados Nome - Cumaru', 'Rapé', 35, 1],
  ['Rapé 15ml - Sabores Variados Nome - Eucalipto', 'Rapé', 40, 5],
  ['Rapé 15ml - Sabores Variados Nome - Paricá', 'Rapé', 40, 3],
  ['Rapé 15ml - Sabores Variados Nome - Sete Ervas', 'Rapé', 40, 2],
  ['Rapé 15ml - Sabores Variados Nome - Tsunu', 'Rapé', 40, 3],
  ['Rapé 15ml - Sabores Variados Nome - Cravo', null, 40, 2],
  ['Rapé 15ml - Sabores Variados Nome - Camomila', null, 40, 0],
  ['Rapé 15ml - Sabores Variados Nome - Menta Cristal', null, 40, 0],
  ['Rapé 15ml - Sabores Variados Nome - Sansara', null, 40, 0],
  ['Rapé 30ml - Sabores Variados', 'Rapé', 0, 0],
  ['Rapé 30ml - Sabores Variados Nome - Artemísia', 'Rapé', 60, 4],
  ['Rapé 30ml - Sabores Variados Nome - Canela de Velho', 'Rapé', 60, 4],
  ['Rapé 30ml - Sabores Variados Nome - Mulateiro', 'Rapé', 70, 2],
  ['Rapé 30ml - Sabores Variados Nome:Paricá', 'Rapé', 60, 2],
  ['Rapé 30ml - Sabores Variados Nome:Sansara', 'Rapé', 60, 0],
  ['Rapé 30ml - Sabores Variados Nome:Tsunu', 'Rapé', 60, 3],
  ['Rapé 30ml - Sabores Variados Nome - Cacau', null, 60, 3],
  ['Rapé 30ml - Sabores Variados Nome:Cravo', null, 60, 4],
  ['Rapé 30ml - Sabores Variados Nome:Eucalipto', null, 60, 3],
  ['Banho de Ervas Portal da Harmonia', null, 20, 2],
  ['Banho de Ervas Portal de Luz', null, 20, 1],
  ['Banho de Ervas Portal de Purificação', null, 0, 2],
  ['Banho de Ervas Portal do Guardião', null, 20, 2],
  ['Chanupa', null, 200, 0],
  ['Kumbaiá - Portal da Harmonia', null, 25, 0],
  ['Kumbaiá - Portal da Luz', null, 25, 5],
  ['Kumbaiá - Portal da Purificação', null, 25, 5],
  ['Kumbaiá - Portal do Guardião', null, 25, 5],
  ['Kuripes', null, 89.99, 24],
  ['Óleo Essencial Portal da Harmonia - 15 ml', null, 49.9, 4],
  ['Óleo Essencial Portal da Luz - 15 ml', null, 49.9, 6],
  ['Óleo Essencial Portal da Purificação - 15 ml', null, 49.9, 0],
  ['Óleo Essencial Portal do Guardião - 15 ml', null, 49.9, 6],
  ['Tabaco in-natura', null, 25, 8],
  ['Tepis', null, 80, 3],
  ['Etiqueta Rapé Cravo 15ml', null, 0, 19],
  ['Etiqueta Kumbaya Portal da Harmonia', null, 0, 19],
  ['Etitequeta Rapé Jurema 15ml', null, 0, 20],
];

const paraLinhaDoBanco = ([nome, categoria, preco, saldo]: Linha): LinhaDeProduto => ({
  nome, preco, estoque: saldo, estoque_reservado: 0, situacao: 'ativo', arquivado_em: null,
  categoria: categoria === null ? null : { descricao: categoria },
});

/** O catálogo como o assistente o vê (já sem itens ocultos). */
export const CATALOGO_DE_REFERENCIA: readonly ItemDoCatalogo[] = montarCatalogo(LINHAS.map(paraLinhaDoBanco), CONHECIMENTO_PORTAL_DO_HAUX);
