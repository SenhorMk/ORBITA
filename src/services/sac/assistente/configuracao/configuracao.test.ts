import { describe, expect, it } from 'vitest';
import { registrosValidos, recuperarPoliticas } from '../politicas';
import {
  aplicarPresetDeTom, carimbarAprovacoes, configuracaoPadrao, ConfiguracaoDoAssistenteSchema, ferramentasPermitidas, pendenciasParaAtivar,
  type ConfiguracaoDoAssistente,
} from './configuracao';
import { conhecimentoDaConfiguracao, instrucoesDeEstilo } from './instrucoes';
import { CATALOGO_DE_MODELOS, chaveTemFormatoValido, custoPorMilMensagens, modeloDoCatalogo } from './modelos';

const ORG = '11111111-1111-4111-8111-111111111111';

function comPolitica(base: ConfiguracaoDoAssistente): ConfiguracaoDoAssistente {
  return { ...base, conhecimento: { ...base.conhecimento, politicas: base.conhecimento.politicas.map((p) => p.tema === 'frete'
    ? { tema: 'frete', situacao: 'confirmada', texto: 'Enviamos pelos Correios para todo o Brasil; o valor aparece no carrinho.',
      aprovadoPor: 'Maria (dona)', aprovadoEm: '2026-12-01T12:00:00.000Z', versao: 2 }
    : p) } };
}

describe('configuração do assistente', () => {
  it('padrão é válido, desligado e com tudo pendente', () => {
    const c = configuracaoPadrao('Loja Exemplo');
    expect(ConfiguracaoDoAssistenteSchema.parse(c)).toEqual(c);
    expect(c.ativo).toBe(false);
    expect(c.identidade.apresentacao).toBe('Assistente virtual da Loja Exemplo');
    expect(c.conhecimento.politicas.every((p) => p.situacao === 'pendente')).toBe(true);
  });

  it('recusa política confirmada sem texto ou sem aprovador, e tema repetido', () => {
    const c = configuracaoPadrao('X Loja');
    const semAprovador = { ...c, conhecimento: { ...c.conhecimento, politicas: [{ tema: 'frete', situacao: 'confirmada', texto: 'Texto suficiente aqui.', aprovadoPor: null, aprovadoEm: null, versao: 1 }] } };
    expect(ConfiguracaoDoAssistenteSchema.safeParse(semAprovador).success).toBe(false);
    const repetido = { ...c, conhecimento: { ...c.conhecimento, politicas: [c.conhecimento.politicas[0], c.conhecimento.politicas[0]] } };
    expect(ConfiguracaoDoAssistenteSchema.safeParse(repetido).success).toBe(false);
  });

  it('recusa modelo fora do catálogo, campo desconhecido e caixa repetida', () => {
    const c = configuracaoPadrao('X Loja');
    expect(ConfiguracaoDoAssistenteSchema.safeParse({ ...c, modelo: 'gpt-qualquer' }).success).toBe(false);
    expect(ConfiguracaoDoAssistenteSchema.safeParse({ ...c, chaveApi: 'sk-ant-xxx' }).success).toBe(false);
    expect(ConfiguracaoDoAssistenteSchema.safeParse({ ...c, canais: { ...c.canais, inboxes: [{ id: 2, numeroWhatsApp: null }, { id: 2, numeroWhatsApp: null }] } }).success).toBe(false);
  });

  it('preset preenche os ajustes de tom', () => {
    const tom = aplicarPresetDeTom(configuracaoPadrao('X Loja').tom, 'profissional');
    expect(tom).toMatchObject({ preset: 'profissional', formalidade: 4, emojis: 'nunca', tratamento: 'senhor' });
  });

  it('permissão desligada tira a ferramenta; permissão "em breve" nunca liga', () => {
    const c = configuracaoPadrao('X Loja');
    expect([...ferramentasPermitidas(c)].sort()).toEqual(['consultar_catalogo', 'consultar_linhas', 'consultar_politica_comercial']);
    const sem = { ...c, permissoes: { ...c.permissoes, catalogo: false, pedidos: true } };
    expect(ferramentasPermitidas(sem).has('consultar_catalogo')).toBe(false);
  });

  it('lista o que falta para ativar', () => {
    const c = configuracaoPadrao('X Loja');
    expect(pendenciasParaAtivar(c, false)).toHaveLength(2);
    expect(pendenciasParaAtivar({ ...c, canais: { ...c.canais, inboxes: [{ id: 1, numeroWhatsApp: null }] } }, true)).toEqual([]);
  });
});

describe('conhecimento gerado da configuração', () => {
  it('política aprovada vira registro válido e fundamentada; pendente não', () => {
    const conhecimento = conhecimentoDaConfiguracao(ORG, comPolitica(configuracaoPadrao('X Loja')));
    expect(registrosValidos(ORG, conhecimento.politicas)).toHaveLength(conhecimento.politicas.length);
    const [frete] = recuperarPoliticas(ORG, conhecimento.politicas, ['quanto custa o frete?'], new Date('2026-12-08T00:00:00Z'));
    expect(frete).toMatchObject({ estado: 'fundamentada' });
    const [trocas] = recuperarPoliticas(ORG, conhecimento.politicas, ['como faço uma troca?'], new Date('2026-12-08T00:00:00Z'));
    expect(trocas).toMatchObject({ estado: 'nao_informada' });
  });

  it('sem permissão de políticas, nenhuma política chega ao assistente', () => {
    const c = comPolitica(configuracaoPadrao('X Loja'));
    expect(conhecimentoDaConfiguracao(ORG, { ...c, permissoes: { ...c.permissoes, politicas: false } }).politicas).toEqual([]);
  });

  it('produto oculto é trecho de texto, não expressão regular', () => {
    const c = configuracaoPadrao('X Loja');
    const { produtosOcultos } = conhecimentoDaConfiguracao(ORG, { ...c, conhecimento: { ...c.conhecimento, produtosOcultos: ['(a+)+$', 'demo'] } });
    expect(produtosOcultos.some((r) => r.test('Kit DEMO'))).toBe(true);
    expect(produtosOcultos.some((r) => r.test('aaaa'))).toBe(false);
    expect(produtosOcultos.some((r) => r.test('caixa (a+)+$'))).toBe(true);
  });
});

describe('instruções de estilo', () => {
  it('reflete o tom e mantém o texto livre delimitado e abaixo das regras', () => {
    const c = configuracaoPadrao('X Loja');
    const texto = instrucoesDeEstilo({ ...c, tom: { ...aplicarPresetDeTom(c.tom, 'profissional'), instrucoesExtras: 'Sempre agradeça a preferência.', evitar: ['barato'] } });
    expect(texto).toMatch(/nunca substituem as regras/u);
    expect(texto).toMatch(/o senhor/u);
    expect(texto).toMatch(/Não use emojis/u);
    expect(texto).toMatch(/"barato"/u);
    expect(texto).toMatch(/<preferencias_da_loja>\nSempre agradeça a preferência.\n<\/preferencias_da_loja>/u);
  });

  it('sem conversa livre, manda assunto fora da loja para a equipe', () => {
    const c = configuracaoPadrao('X Loja');
    expect(instrucoesDeEstilo({ ...c, permissoes: { ...c.permissoes, conversaLivre: false } })).toMatch(/encaminhar/u);
  });
});

describe('catálogo de modelos', () => {
  it('ids únicos, Haiku 5.5 recomendado e custo estimado', () => {
    expect(new Set(CATALOGO_DE_MODELOS.map((m) => m.id)).size).toBe(CATALOGO_DE_MODELOS.length);
    const haiku = modeloDoCatalogo('claude-haiku-5-5');
    expect(haiku?.selo).toBe('recomendado');
    expect(custoPorMilMensagens(haiku!)).toBe(0.48);
  });

  it('confere o formato da chave por provedor', () => {
    expect(chaveTemFormatoValido('anthropic', 'sk-ant-api03-' + 'a'.repeat(30))).toBe(true);
    expect(chaveTemFormatoValido('anthropic', 'gsk_' + 'a'.repeat(30))).toBe(false);
    expect(chaveTemFormatoValido('groq', 'gsk_' + 'a'.repeat(30))).toBe(true);
  });
});

describe('carimbo de aprovação', () => {
  const ATOR = '22222222-2222-4222-8222-222222222222';
  const agora = new Date('2026-12-08T10:00:00.000Z');
  it('ignora aprovador vindo da tela e carimba o ator do servidor', () => {
    const base = configuracaoPadrao('X Loja');
    const nova = comPolitica(base);
    const carimbada = carimbarAprovacoes(base, nova, ATOR, agora);
    const frete = carimbada.conhecimento.politicas.find((p) => p.tema === 'frete');
    expect(frete).toMatchObject({ situacao: 'confirmada', aprovadoPor: ATOR, aprovadoEm: agora.toISOString(), versao: 2 });
  });
  it('mantém a aprovação anterior quando nada mudou', () => {
    const base = carimbarAprovacoes(configuracaoPadrao('X Loja'), comPolitica(configuracaoPadrao('X Loja')), ATOR, agora);
    const depois = carimbarAprovacoes(base, base, '33333333-3333-4333-8333-333333333333', new Date('2026-12-09T00:00:00Z'));
    expect(depois.conhecimento.politicas).toEqual(base.conhecimento.politicas);
  });
});
