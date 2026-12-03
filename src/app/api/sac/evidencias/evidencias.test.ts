import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import type { OrganizationContextResult } from '@/lib/organizationAuthorization';
import type { VerifiedOrganizationScope } from '@/lib/verifiedOrganizationScope';
import { EvidenciasIndisponiveis, excluirEvidencia, lerEvidenciasDaConversa, type LeituraDasEvidencias } from '@/services/sac/evidenciasDaConversa';

import { criarRotasDasEvidencias, type DependenciasDasEvidencias } from './handlers';

const ORG_A = '22222222-2222-4222-8222-222222222222';
const ORG_B = '99999999-9999-4999-8999-999999999999';
const USUARIO = '70000000-0000-4000-8000-000000000001';
const CONVERSA = '44444444-4444-4444-8444-444444444444';
const EVIDENCIA = '33333333-3333-4333-8333-333333333333';
const MENSAGEM = '55555555-5555-4555-8555-555555555555';
const URL = 'https://orbita.test/api/sac/evidencias';

function sessao(capabilities: readonly string[]): OrganizationContextResult {
  return {
    _tag: 'OrganizationContextResolved',
    context: { actorId: USUARIO, organizationId: ORG_A, role: 'member', capabilities: new Set(capabilities) },
  } as unknown as OrganizationContextResult;
}

const lida: LeituraDasEvidencias = {
  _tag: 'Lida',
  evidencias: [{
    id: EVIDENCIA, mensagemId: MENSAGEM, casoId: null, posicao: 1, status: 'limpa', motivo: null, largura: 640, altura: 480,
    recebidaEm: '2026-11-16T10:00:00Z', url: 'https://storage.test/assinada?token=x',
  }],
};

function deps(contexto: OrganizationContextResult, leitura: LeituraDasEvidencias = lida) {
  return {
    resolverContexto: vi.fn(async () => contexto),
    ler: vi.fn<DependenciasDasEvidencias['ler']>(async () => leitura),
    excluir: vi.fn<DependenciasDasEvidencias['excluir']>(async () => 'excluida'),
  };
}

describe('GET /api/sac/evidencias', () => {
  it('a organização vem da sessão (a da URL é ignorada); a resposta não vai para cache', async () => {
    const d = deps(sessao(['organization:access']));
    const res = await criarRotasDasEvidencias(d).listar(new Request(`${URL}?conversaId=${CONVERSA}&organizacaoId=${ORG_B}`));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ success: true, versao: 1, evidencias: lida.evidencias });
    expect(d.ler).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG_A }), CONVERSA);
  });

  it('sem sessão, sem vínculo ou sem capacidade: nega sem ler', async () => {
    for (const [contexto, status] of [[{ _tag: 'SessionMissing' }, 401], [{ _tag: 'OrganizationAccessDenied' }, 403]] as const) {
      const d = deps(contexto as OrganizationContextResult);
      expect((await criarRotasDasEvidencias(d).listar(new Request(`${URL}?conversaId=${CONVERSA}`))).status).toBe(status);
      expect(d.ler).not.toHaveBeenCalled();
    }
    const semCapacidade = deps(sessao([]));
    expect((await criarRotasDasEvidencias(semCapacidade).listar(new Request(`${URL}?conversaId=${CONVERSA}`))).status).toBe(403);
    expect(semCapacidade.ler).not.toHaveBeenCalled();
  });

  it('conversa inválida: 400; de outra organização: 404; banco fora: 503', async () => {
    const d = deps(sessao(['organization:access']));
    expect((await criarRotasDasEvidencias(d).listar(new Request(`${URL}?conversaId=1`))).status).toBe(400);
    const alheia = deps(sessao(['organization:access']), { _tag: 'ConversaNaoEncontrada' });
    expect((await criarRotasDasEvidencias(alheia).listar(new Request(`${URL}?conversaId=${CONVERSA}`))).status).toBe(404);
    const fora = deps(sessao(['organization:access']));
    fora.ler.mockRejectedValue(new EvidenciasIndisponiveis());
    expect((await criarRotasDasEvidencias(fora).listar(new Request(`${URL}?conversaId=${CONVERSA}`))).status).toBe(503);
  });
});

describe('DELETE /api/sac/evidencias', () => {
  it('só quem administra exclui; atendente recebe 403 sem efeito', async () => {
    const atendente = deps(sessao(['organization:access']));
    expect((await criarRotasDasEvidencias(atendente).excluir(new Request(`${URL}?evidenciaId=${EVIDENCIA}`, { method: 'DELETE' }))).status).toBe(403);
    expect(atendente.excluir).not.toHaveBeenCalled();

    const gestor = deps(sessao(['organization:access', 'organization:manage']));
    const res = await criarRotasDasEvidencias(gestor).excluir(new Request(`${URL}?evidenciaId=${EVIDENCIA}`, { method: 'DELETE' }));
    expect(await res.json()).toEqual({ success: true, versao: 1, resultado: 'excluida' });
    expect(gestor.excluir).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG_A }), EVIDENCIA);
  });

  it('evidência de outra organização ou inexistente: 404; id inválido: 400', async () => {
    const gestor = deps(sessao(['organization:access', 'organization:manage']));
    gestor.excluir.mockResolvedValue('inexistente');
    expect((await criarRotasDasEvidencias(gestor).excluir(new Request(`${URL}?evidenciaId=${EVIDENCIA}`, { method: 'DELETE' }))).status).toBe(404);
    expect((await criarRotasDasEvidencias(gestor).excluir(new Request(`${URL}?evidenciaId=x`, { method: 'DELETE' }))).status).toBe(400);
  });
});

const ESCOPO = { organizationId: ORG_A, actorId: USUARIO, role: 'member' } as VerifiedOrganizationScope;

function banco(data: unknown, assinadas: unknown = [], error: unknown = null) {
  const createSignedUrls = vi.fn(async () => ({ data: assinadas, error: null }));
  const cliente = { rpc: vi.fn(async () => ({ data, error })), storage: { from: vi.fn(() => ({ createSignedUrls })) } };
  return { cliente: cliente as unknown as SupabaseClient, rpc: cliente.rpc, createSignedUrls };
}

const linha = (campos: Record<string, unknown>) => ({
  id: EVIDENCIA, mensagem_id: MENSAGEM, caso_id: null, posicao: 1, status: 'limpa', motivo: null, mime: 'image/jpeg', bytes: 10,
  largura: 640, altura: 480, caminho_objeto: `${ORG_A}/${EVIDENCIA}.webp`, recebida_em: '2026-11-16T10:00:00Z', concluida_em: null, ...campos,
});

describe('lerEvidenciasDaConversa', () => {
  it('assina só a cópia limpa da própria organização, por 60 s; o caminho não sai', async () => {
    const caminho = `${ORG_A}/${EVIDENCIA}.webp`;
    const b = banco({ resultado: 'lista', evidencias: [linha({}), linha({ id: MENSAGEM, status: 'pendente', caminho_objeto: null })] },
      [{ path: caminho, signedUrl: 'https://storage.test/x', error: null }]);
    const lida2 = await lerEvidenciasDaConversa(b.cliente, ESCOPO, CONVERSA);
    expect(b.rpc).toHaveBeenCalledWith('listar_evidencias_da_conversa_sac', { p_organizacao_id: ORG_A, p_conversa_id_local: CONVERSA });
    expect(b.createSignedUrls).toHaveBeenCalledWith([caminho], 60);
    expect(lida2._tag === 'Lida' && lida2.evidencias.map((e) => e.url)).toEqual(['https://storage.test/x', null]);
    expect(JSON.stringify(lida2)).not.toContain('.webp');
  });

  it('caminho que não é o da evidência nesta organização nunca é assinado', async () => {
    const b = banco({ resultado: 'lista', evidencias: [linha({ caminho_objeto: `${ORG_B}/${EVIDENCIA}.webp` })] });
    const lida2 = await lerEvidenciasDaConversa(b.cliente, ESCOPO, CONVERSA);
    expect(b.createSignedUrls).not.toHaveBeenCalled();
    expect(lida2._tag === 'Lida' && lida2.evidencias[0].url).toBeNull();
  });

  it('conversa alheia, resposta fora do contrato e erro do banco', async () => {
    expect(await lerEvidenciasDaConversa(banco({ resultado: 'conversa_inexistente' }).cliente, ESCOPO, CONVERSA)).toEqual({ _tag: 'ConversaNaoEncontrada' });
    await expect(lerEvidenciasDaConversa(banco({ resultado: 'lista', evidencias: [linha({ status: 'quem sabe' })] }).cliente, ESCOPO, CONVERSA))
      .rejects.toBeInstanceOf(EvidenciasIndisponiveis);
    await expect(lerEvidenciasDaConversa(banco(null, [], { code: '57014' }).cliente, ESCOPO, CONVERSA)).rejects.toBeInstanceOf(EvidenciasIndisponiveis);
  });

  it('excluir passa organização e ator da sessão', async () => {
    const b = banco('excluida');
    expect(await excluirEvidencia(b.cliente, ESCOPO, EVIDENCIA)).toBe('excluida');
    expect(b.rpc).toHaveBeenCalledWith('excluir_evidencia_sac', { p_organizacao_id: ORG_A, p_evidencia_id: EVIDENCIA, p_ator_id: USUARIO });
  });
});
