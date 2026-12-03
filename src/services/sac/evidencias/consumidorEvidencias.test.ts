import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../../../lib/observability/logger';

import { consumirEvidenciasUmaVez, type DependenciasDoConsumidor, type EvidenciaReivindicada, type PortaDoConsumidorEvidencias } from './consumidorEvidencias';
import { conferirImagem } from './imagemDaEvidencia';

const ORG = '22222222-2222-4222-8222-222222222222';
const CONEXAO = '44444444-4444-4444-8444-444444444444';
const URL_DA_FOTO = 'https://chatwoot.exemplo/rails/active_storage/blobs/redirect/assinado/foto.jpg';

const evidencia = (campos: Partial<EvidenciaReivindicada> = {}): EvidenciaReivindicada => ({
  evidenciaId: '33333333-3333-4333-8333-333333333333', organizacaoId: ORG, conexaoId: CONEXAO, origemUrl: URL_DA_FOTO,
  tentativas: 1, fencingToken: 7, ...campos,
});

function porta(lista: EvidenciaReivindicada[], campos: Partial<PortaDoConsumidorEvidencias> = {}) {
  return {
    reivindicar: vi.fn(async () => lista),
    origensDaConexao: vi.fn(async () => ({ _tag: 'Origens', origens: new Set(['https://chatwoot.exemplo']) }) as const),
    guardar: vi.fn(async () => true),
    concluir: vi.fn(async (_p: unknown, d: { _tag: string }) => (d._tag === 'Limpa' ? 'limpa' : d._tag === 'Rejeitada' ? 'rejeitada' : 'pendente')),
    reivindicarRemocoes: vi.fn(async () => []),
    removerObjeto: vi.fn(async () => true),
    concluirRemocao: vi.fn(async () => 'removido'),
    ...campos,
  } satisfies PortaDoConsumidorEvidencias;
}

async function deps(): Promise<DependenciasDoConsumidor & { baixar: ReturnType<typeof vi.fn> }> {
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 9, g: 9, b: 9 } } }).png().toBuffer();
  return { antivirus: { examinar: vi.fn(async () => ({ _tag: 'Limpo' }) as const) }, conferir: conferirImagem, baixar: vi.fn(async () => ({ _tag: 'Baixado', bytes }) as const) };
}

const opcoes = { workerId: 'w1', limite: 5, leaseSegundos: 60, deveParar: () => false };

afterEach(() => vi.restoreAllMocks());

describe('consumirEvidenciasUmaVez', () => {
  it('foto limpa: só as origens da conexão da evidência entram na política; conclui com a posse reivindicada', async () => {
    const p = porta([evidencia()]);
    const d = await deps();
    const resumo = await consumirEvidenciasUmaVez(p, d, opcoes);
    expect(resumo).toMatchObject({ reivindicadas: 1, limpas: 1 });
    expect(p.origensDaConexao).toHaveBeenCalledWith(ORG, CONEXAO);
    expect(d.baixar).toHaveBeenCalledWith(URL_DA_FOTO, new Set(['https://chatwoot.exemplo']));
    expect(p.concluir).toHaveBeenCalledWith({ evidenciaId: evidencia().evidenciaId, workerId: 'w1', fencingToken: 7 }, expect.objectContaining({ _tag: 'Limpa' }));
  });

  it('conexão removida (ou sem conexão): rejeitada sem baixar; conexão fora do ar: volta à fila', async () => {
    const d = await deps();
    const removida = porta([evidencia(), evidencia({ conexaoId: null })], { origensDaConexao: vi.fn(async () => ({ _tag: 'Removida' }) as const) });
    expect(await consumirEvidenciasUmaVez(removida, d, opcoes)).toMatchObject({ rejeitadas: 2 });
    const fora = porta([evidencia()], { origensDaConexao: vi.fn(async () => ({ _tag: 'Indisponivel' }) as const) });
    expect(await consumirEvidenciasUmaVez(fora, d, opcoes)).toMatchObject({ falhas: 1 });
    expect(d.baixar).not.toHaveBeenCalled();
  });

  it('exceção no meio: vira falha que volta à fila, e o log não leva a URL', async () => {
    const erro = vi.spyOn(logger, 'error');
    const info = vi.spyOn(logger, 'info');
    const d = await deps();
    d.baixar.mockRejectedValue(new Error(`caiu em ${URL_DA_FOTO}`));
    const p = porta([evidencia()]);
    expect(await consumirEvidenciasUmaVez(p, d, opcoes)).toMatchObject({ falhas: 1 });
    expect(JSON.stringify([...info.mock.calls, ...erro.mock.calls])).not.toContain('active_storage');
  });

  it('posse perdida (excluída no meio) é contada, não repetida', async () => {
    const p = porta([evidencia()], { concluir: vi.fn(async () => 'posse_perdida') });
    expect(await consumirEvidenciasUmaVez(p, await deps(), opcoes)).toMatchObject({ possePerdida: 1, limpas: 0 });
  });

  it('drena a fila de remoção; falha do Storage adia', async () => {
    const p = porta([], {
      reivindicarRemocoes: vi.fn(async () => [{ remocaoId: 1, caminho: 'a' }, { remocaoId: 2, caminho: 'b' }]),
      removerObjeto: vi.fn(async (c: string) => c === 'a'),
    });
    expect(await consumirEvidenciasUmaVez(p, await deps(), opcoes)).toMatchObject({ objetosRemovidos: 1 });
    expect(p.concluirRemocao).toHaveBeenCalledWith(1, 'w1', true);
    expect(p.concluirRemocao).toHaveBeenCalledWith(2, 'w1', false);
  });

  it('parada pedida: não processa o lote nem a fila de remoção', async () => {
    const p = porta([evidencia()]);
    await consumirEvidenciasUmaVez(p, await deps(), { ...opcoes, deveParar: () => true });
    expect(p.concluir).not.toHaveBeenCalled();
    expect(p.reivindicarRemocoes).not.toHaveBeenCalled();
  });
});
