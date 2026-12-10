import type { ConhecimentoDaOrganizacao } from '../conhecimento';
import type { RegistroDePolitica } from '../politicas';
import { TEMAS_DE_POLITICA, temPermissao, type ConfiguracaoDoAssistente, type Tom } from './configuracao';

/**
 * Transforma a configuração que o cliente salvou no que o pipeline do
 * assistente já entende: o `ConhecimentoDaOrganizacao` (consultado pelas
 * ferramentas) e as instruções de estilo (somadas às regras globais).
 */

const FORMALIDADE = ['bem informal, como numa conversa entre amigos', 'informal e próximo', 'equilibrado, nem formal nem informal',
  'cordial e formal', 'bem formal e protocolar'] as const;
const TAMANHO: Record<Tom['tamanho'], string> = {
  curta: 'Respostas curtas: 1 a 2 frases, só o essencial.',
  media: 'Respostas de tamanho médio: até 4 frases curtas.',
  detalhada: 'Pode detalhar quando ajudar: até 6 frases, sem enrolar.',
};
const EMOJIS: Record<Tom['emojis'], string> = {
  nunca: 'Não use emojis.',
  pouco: 'No máximo um emoji por resposta, só quando combinar.',
  livre: 'Pode usar emojis com naturalidade, sem exagero.',
};

/** Instruções de estilo da loja. Vêm depois das regras globais e não as substituem. */
export function instrucoesDeEstilo(config: Pick<ConfiguracaoDoAssistente, 'tom' | 'identidade' | 'permissoes'>): string {
  const { tom } = config;
  const linhas = [
    'PREFERÊNCIAS DA LOJA (estilo; nunca substituem as regras acima):',
    `Tom ${FORMALIDADE[tom.formalidade - 1]}.`,
    TAMANHO[tom.tamanho],
    EMOJIS[tom.emojis],
    tom.tratamento === 'senhor' ? 'Trate o cliente por "o senhor"/"a senhora".' : 'Trate o cliente por "você".',
  ];
  if (tom.evitar.length) linhas.push(`Não use estas palavras ou expressões: ${tom.evitar.map((p) => `"${p}"`).join(', ')}.`);
  if (!temPermissao(config, 'conversaLivre')) {
    linhas.push('Assuntos que não sejam da loja (produtos, políticas, pedidos): use acao "encaminhar". Cumprimento e agradecimento você pode responder.');
  }
  if (tom.instrucoesExtras) linhas.push('Pedidos da loja sobre o jeito de responder:', `<preferencias_da_loja>\n${tom.instrucoesExtras}\n</preferencias_da_loja>`);
  return linhas.join('\n');
}

const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Descrição curta do tom para o bloco de contexto (onde o pipeline atual já o lê). */
function tomResumido(tom: Tom): string {
  return `${FORMALIDADE[tom.formalidade - 1]}; ${TAMANHO[tom.tamanho].toLowerCase()}`;
}

export function conhecimentoDaConfiguracao(organizacaoId: string, config: ConfiguracaoDoAssistente): ConhecimentoDaOrganizacao {
  const politicas: RegistroDePolitica[] = config.conhecimento.politicas.map((p) => {
    const tema = TEMAS_DE_POLITICA[p.tema];
    const base = { id: `loja.${p.tema}`, organizacaoId, tema: tema.titulo.toLowerCase(), perguntas: tema.perguntas, sinonimos: tema.sinonimos, versao: p.versao };
    return p.situacao === 'confirmada'
      ? { ...base, situacao: 'confirmada', texto: p.texto, fonte: 'Aprovado na aba Assistente do ORBITA', aprovadoPor: p.aprovadoPor,
        vigencia: { inicio: p.aprovadoEm, fim: null } }
      : { ...base, situacao: p.situacao, texto: null, fonte: null, aprovadoPor: null, vigencia: { inicio: null, fim: null } };
  });
  const linhas = config.conhecimento.linhas.map((l, i) => ({
    nome: l.nome, codigo: `L${String(i + 1).padStart(3, '0')}`, categoria: l.categoria, sintese: l.sintese,
    perfilAromatico: l.perfilAromatico, descricao: l.descricao, palavrasChave: l.palavrasChave, essencias: l.essencias,
  }));
  return {
    organizacaoId,
    nomeDaMarca: config.identidade.nomeDaMarca,
    identificacao: config.identidade.apresentacao,
    tom: tomResumido(config.tom),
    linhas: temPermissao(config, 'linhas') ? linhas : [],
    observacoesDasLinhas: config.conhecimento.cuidados,
    termosDaFamilia: [...new Set(linhas.flatMap((l) => [l.categoria.toLowerCase(), ...l.palavrasChave]).filter(Boolean))].slice(0, 60),
    politicas: temPermissao(config, 'politicas') ? politicas : [],
    // Texto que o cliente digitou, nunca regex dele: casa como trecho do nome, sem risco de expressão maliciosa.
    produtosOcultos: config.conhecimento.produtosOcultos.map((t) => new RegExp(escapar(t), 'iu')),
  };
}
