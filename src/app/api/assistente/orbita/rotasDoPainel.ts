import { POST as salvarCliente } from '@/app/api/clientes/update/route';
import { POST as mudarSituacao } from '@/app/api/pedidos/status/route';
import type { RotasDoPainel } from '@/services/assistenteAdministrativo/acoes/adaptadorDasAcoes';

/**
 * As rotas que os botões do painel chamam. O assistente executa por elas, e não
 * por um caminho próprio, para herdar escopo, permissão, validação, auditoria e
 * a escrita no Bling já testados.
 */
export const rotasDoPainel: RotasDoPainel = { mudarSituacao, salvarCliente };
