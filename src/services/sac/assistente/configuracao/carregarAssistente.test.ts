import { describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';
import { configuracaoPadrao } from './configuracao';
import { carregarAssistente, criarFonteDoAssistente, type DependenciasDaCarga } from './carregarAssistente';

const ORG = '11111111-1111-4111-8111-111111111111';
const ligada = { ...configuracaoPadrao('Loja X'), ativo: true, canais: { inboxes: [{ id: 2, numeroWhatsApp: null }], limiteDiario: 50 } };

function deps(data: unknown, error: unknown = null): DependenciasDaCarga & { criarModelo: ReturnType<typeof vi.fn> } {
  return { rpc: vi.fn(async () => ({ data, error })), decifrar: (c) => (c === 'aa:bb:cc' ? 'sk-ant-api03-chave' : null),
    criarModelo: vi.fn(() => ({ modelId: 'falso' }) as unknown as LanguageModel) };
}

describe('carga da configuração pelo worker', () => {
  it('sem linha no banco: SemConfiguracao (vale a configuração antiga)', async () => {
    expect(await carregarAssistente(deps(null), ORG)).toEqual({ _tag: 'SemConfiguracao' });
  });

  it('desligado não cria modelo', async () => {
    const d = deps({ config: configuracaoPadrao('Loja X'), versao: 3, provedor: 'anthropic', chaveCifrada: 'aa:bb:cc' });
    expect(await carregarAssistente(d, ORG)).toMatchObject({ _tag: 'Desligado', versao: 3 });
    expect(d.criarModelo).not.toHaveBeenCalled();
  });

  it('pronto: decifra a chave, monta conhecimento, estilo e ferramentas', async () => {
    const d = deps({ config: ligada, versao: 4, provedor: 'anthropic', chaveCifrada: 'aa:bb:cc' });
    const r = await carregarAssistente(d, ORG);
    expect(r._tag).toBe('Pronto');
    if (r._tag !== 'Pronto') return;
    expect(r.conhecimento.organizacaoId).toBe(ORG);
    expect(r.estilo).toMatch(/PREFERÊNCIAS DA LOJA/u);
    expect(r.permitidas.has('consultar_catalogo')).toBe(true);
    expect(d.criarModelo).toHaveBeenCalledWith(expect.objectContaining({ id: 'claude-haiku-5-5' }), 'sk-ant-api03-chave');
  });

  it('fecha: chave de outro provedor, chave que não decifra, configuração inválida, banco fora', async () => {
    expect(await carregarAssistente(deps({ config: ligada, versao: 1, provedor: 'groq', chaveCifrada: 'aa:bb:cc' }), ORG)).toMatchObject({ motivo: 'sem_chave' });
    expect(await carregarAssistente(deps({ config: ligada, versao: 1, provedor: 'anthropic', chaveCifrada: 'xx:yy:zz' }), ORG)).toMatchObject({ motivo: 'chave_ilegivel' });
    expect(await carregarAssistente(deps({ config: { ...ligada, modelo: 'nada' }, versao: 1 }), ORG)).toMatchObject({ motivo: 'configuracao_invalida' });
    expect(await carregarAssistente(deps(null, { message: 'x' }), ORG)).toMatchObject({ motivo: 'banco' });
  });

  it('cache curto; falha de banco não fica em cache', async () => {
    let t = 0;
    const d = deps({ config: ligada, versao: 1, provedor: 'anthropic', chaveCifrada: 'aa:bb:cc' });
    const ler = criarFonteDoAssistente(d, ORG, { ttlMs: 1000, agora: () => t });
    await ler(); await ler();
    expect(d.rpc).toHaveBeenCalledTimes(1);
    t = 1500; await ler();
    expect(d.rpc).toHaveBeenCalledTimes(2);
    const fora = deps(null, { message: 'x' });
    const lerFora = criarFonteDoAssistente(fora, ORG, { ttlMs: 1000, agora: () => 0 });
    await lerFora(); await lerFora();
    expect(fora.rpc).toHaveBeenCalledTimes(2);
  });
});
