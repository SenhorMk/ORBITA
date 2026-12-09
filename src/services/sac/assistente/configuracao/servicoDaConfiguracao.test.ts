import { describe, expect, it, vi } from 'vitest';
import { configuracaoPadrao, type ConfiguracaoDoAssistente } from './configuracao';
import { lerAssistente, removerChave, salvarAssistente, salvarChave, type DependenciasDoAssistente, type RespostaRpc } from './servicoDaConfiguracao';

const ATOR = { organizacaoId: '11111111-1111-4111-8111-111111111111', atorId: '22222222-2222-4222-8222-222222222222' };
const CHAVE_ANTHROPIC = 'sk-ant-api03-' + 'x'.repeat(40);

function banco(inicial: { config?: ConfiguracaoDoAssistente | null; versao?: number; chave?: unknown } = {}) {
  const estado = { config: inicial.config ?? null, versao: inicial.versao ?? 0, chave: inicial.chave ?? null };
  const rpc = vi.fn(async (nome: string, a: Record<string, unknown>): Promise<RespostaRpc> => {
    if (nome === 'ler_configuracao_assistente') return { data: { ...estado }, error: null };
    if (nome === 'salvar_configuracao_assistente') {
      if (a.p_versao !== estado.versao) return { data: 'conflito', error: null };
      estado.config = a.p_config as ConfiguracaoDoAssistente; estado.versao += 1;
      return { data: 'aplicado', error: null };
    }
    if (nome === 'salvar_chave_api_assistente') {
      estado.chave = { provedor: a.p_provedor, final: a.p_final, situacao: a.p_situacao, testadaEm: '2026-12-08T10:00:00.000Z' };
      return { data: null, error: null };
    }
    if (nome === 'remover_chave_api_assistente') { estado.chave = null; return { data: true, error: null }; }
    return { data: null, error: { code: 'XX000' } };
  });
  const deps: DependenciasDoAssistente = {
    rpc, cifrar: (t) => `aa:bb:${Buffer.from(t).toString('hex')}`,
    testarChave: vi.fn(async () => 'valida' as const), auditar: vi.fn(async () => undefined), agora: () => new Date('2026-12-08T10:00:00.000Z'),
  };
  return { estado, deps, rpc };
}

describe('serviço da aba Assistente', () => {
  it('organização sem configuração recebe o padrão com o nome dela', async () => {
    const { deps } = banco();
    const r = await lerAssistente(deps, ATOR, 'Loja da Ana');
    expect(r.ok && r.config.identidade.nomeDaMarca).toBe('Loja da Ana');
    expect(r.ok && r.versao).toBe(0);
    expect(r.ok && r.pendencias.length).toBeGreaterThan(0);
  });

  it('sem gestão o banco nega e a rota responde 403', async () => {
    const { deps } = banco();
    deps.rpc = async () => ({ data: null, error: { code: '42501' } });
    expect(await lerAssistente(deps, ATOR, 'X')).toMatchObject({ ok: false, status: 403 });
  });

  it('salva, sobe a versão, audita sem conteúdo e recusa versão velha', async () => {
    const { deps, estado } = banco();
    const config = configuracaoPadrao('Loja da Ana');
    const r = await salvarAssistente(deps, ATOR, { config, versaoEsperada: 0 });
    expect(r).toMatchObject({ ok: true, versao: 1 });
    expect(estado.versao).toBe(1);
    const auditoria = vi.mocked(deps.auditar).mock.calls[0];
    expect(auditoria[1]).toBe('assistant.config_changed');
    expect(JSON.stringify(auditoria[2])).not.toMatch(/instrucoesExtras|Loja da Ana/u);
    expect(await salvarAssistente(deps, ATOR, { config, versaoEsperada: 0 })).toMatchObject({ ok: false, status: 409 });
  });

  it('não liga sem chave testada nem canal, e diz o que falta', async () => {
    const { deps } = banco();
    const r = await salvarAssistente(deps, ATOR, { config: { ...configuracaoPadrao('X Loja'), ativo: true }, versaoEsperada: 0 });
    expect(r).toMatchObject({ ok: false, status: 422, motivo: 'nao_pode_ativar' });
    expect(!r.ok && r.detalhes?.length).toBe(2);
  });

  it('liga com chave válida do mesmo provedor e um canal', async () => {
    const { deps } = banco({ chave: { provedor: 'anthropic', final: 'xxxx', situacao: 'valida', testadaEm: null } });
    const config = { ...configuracaoPadrao('X Loja'), ativo: true, canais: { inboxes: [{ id: 2, numeroWhatsApp: '5551900000888' }], limiteDiario: 50 } };
    expect(await salvarAssistente(deps, ATOR, { config, versaoEsperada: 0 })).toMatchObject({ ok: true });
    // Trocar para um modelo do Google com chave da Anthropic volta a travar.
    expect(await salvarAssistente(deps, ATOR, { config: { ...config, modelo: 'gemini-3.1-flash-lite' }, versaoEsperada: 1 }))
      .toMatchObject({ ok: false, motivo: 'nao_pode_ativar' });
  });

  it('configuração inválida volta com o campo do problema', async () => {
    const { deps } = banco();
    const r = await salvarAssistente(deps, ATOR, { config: { ...configuracaoPadrao('X Loja'), modelo: 'inventado' }, versaoEsperada: 0 });
    expect(r).toMatchObject({ ok: false, status: 422, motivo: 'configuracao_invalida' });
    expect(!r.ok && r.detalhes?.[0]).toMatch(/^modelo/u);
  });

  it('chave: testa, cifra, guarda só o final e audita sem a chave', async () => {
    const { deps, rpc } = banco();
    const r = await salvarChave(deps, ATOR, { provedor: 'anthropic', chave: CHAVE_ANTHROPIC });
    expect(r).toMatchObject({ ok: true, chave: { provedor: 'anthropic', final: 'xxxx', situacao: 'valida' } });
    const gravacao = rpc.mock.calls.find(([n]) => n === 'salvar_chave_api_assistente')![1];
    expect(gravacao.p_chave_cifrada).not.toContain(CHAVE_ANTHROPIC);
    expect(JSON.stringify(vi.mocked(deps.auditar).mock.calls)).not.toContain(CHAVE_ANTHROPIC);
    expect(JSON.stringify(r)).not.toContain(CHAVE_ANTHROPIC);
  });

  it('chave: formato errado nem chega ao provedor; recusada não é guardada', async () => {
    const { deps, rpc } = banco();
    expect(await salvarChave(deps, ATOR, { provedor: 'anthropic', chave: 'gsk_' + 'a'.repeat(30) })).toMatchObject({ status: 422, motivo: 'formato_de_chave_invalido' });
    expect(deps.testarChave).not.toHaveBeenCalled();
    vi.mocked(deps.testarChave).mockResolvedValueOnce('recusada');
    expect(await salvarChave(deps, ATOR, { provedor: 'anthropic', chave: CHAVE_ANTHROPIC })).toMatchObject({ status: 422, motivo: 'chave_recusada' });
    expect(rpc.mock.calls.some(([n]) => n === 'salvar_chave_api_assistente')).toBe(false);
  });

  it('chave: sem gestão não gasta chamada no provedor', async () => {
    const { deps } = banco();
    deps.rpc = async () => ({ data: null, error: { code: '42501' } });
    expect(await salvarChave(deps, ATOR, { provedor: 'anthropic', chave: CHAVE_ANTHROPIC })).toMatchObject({ status: 403 });
    expect(deps.testarChave).not.toHaveBeenCalled();
  });

  it('remove a chave', async () => {
    const { deps, estado } = banco({ chave: { provedor: 'groq', final: 'abcd', situacao: 'valida', testadaEm: null } });
    expect(await removerChave(deps, ATOR)).toEqual({ ok: true });
    expect(estado.chave).toBeNull();
  });
});
