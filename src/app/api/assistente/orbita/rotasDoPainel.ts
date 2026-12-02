import { POST as excluirCliente } from '@/app/api/clientes/delete/route';
import { POST as salvarCliente } from '@/app/api/clientes/update/route';
import { POST as lancarDespesa } from '@/app/api/financeiro/route';
import { POST as emitirNfe } from '@/app/api/nfe/route';
import { POST as mudarSituacao } from '@/app/api/pedidos/status/route';
import { POST as arquivarProduto } from '@/app/api/produtos/arquivar/route';
import { POST as salvarProduto } from '@/app/api/produtos/update/route';
import type { RotasDoPainel } from '@/services/assistenteAdministrativo/acoes/adaptadorDasAcoes';

/**
 * As rotas que os botões do painel chamam. O assistente executa por elas, e não
 * por um caminho próprio, para herdar escopo, permissão, validação, auditoria e
 * a escrita no Bling já testados.
 */
export const rotasDoPainel: RotasDoPainel = {
  mudarSituacao, salvarCliente, salvarProduto, arquivarProduto, emitirNfe, excluirCliente, lancarDespesa,
};
