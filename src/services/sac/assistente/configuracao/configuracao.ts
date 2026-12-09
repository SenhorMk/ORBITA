import { z } from 'zod';
import type { NomeDaFerramenta } from '../ferramentas';
import { CATALOGO_DE_MODELOS } from './modelos';

/**
 * Configuração do assistente de atendimento de uma organização, editada pelo
 * próprio cliente dentro do ORBITA (aba Assistente).
 *
 * Como o assistente é "adestrado" sem treinar modelo:
 * - Tom e identidade viram instruções de estilo (`instrucoes.ts`).
 * - Conhecimento (políticas aprovadas, linhas de produto, cuidados da marca)
 *   vira o `ConhecimentoDaOrganizacao` que as ferramentas consultam.
 * - Permissões decidem quais ferramentas existem para o modelo. Ferramenta
 *   sem permissão não roda, então o dado nem chega ao modelo.
 * Preço e estoque continuam vindo só do ERP; nada disso fica aqui.
 *
 * A chave de API não faz parte deste objeto: fica cifrada no cofre de
 * credenciais e nunca volta ao navegador.
 */

export const PERMISSOES = {
  catalogo: { nome: 'Consultar produtos, preços e estoque', descricao: 'Busca no catálogo do ERP. Sem ela o assistente não fala de preço nem de estoque.',
    ferramenta: 'consultar_catalogo', disponivel: true },
  linhas: { nome: 'Descrever e recomendar linhas de produto', descricao: 'Usa as descrições cadastradas na aba Conhecimento para comparar e indicar.',
    ferramenta: 'consultar_linhas', disponivel: true },
  politicas: { nome: 'Informar políticas da loja', descricao: 'Responde sobre frete, pagamento, trocas etc. Só usa textos que você aprovou.',
    ferramenta: 'consultar_politica_comercial', disponivel: true },
  conversaLivre: { nome: 'Conversar sobre outros assuntos', descricao: 'Responde cumprimentos e assuntos gerais. Desligada, tudo que não for da loja vai para a equipe.',
    ferramenta: null, disponivel: true },
  pedidos: { nome: 'Consultar andamento de pedidos', descricao: 'Em breve: exige verificar a identidade do cliente antes.',
    ferramenta: null, disponivel: false },
  trocas: { nome: 'Propor trocas', descricao: 'Em breve: a proposta sempre passa pela equipe antes de valer.',
    ferramenta: null, disponivel: false },
} as const satisfies Record<string, { nome: string; descricao: string; ferramenta: NomeDaFerramenta | null; disponivel: boolean }>;
export type Permissao = keyof typeof PERMISSOES;
const NOMES_DE_PERMISSAO = Object.keys(PERMISSOES) as [Permissao, ...Permissao[]];

/** Temas de política que toda loja tem; cada um já sabe como o cliente costuma perguntar. */
export const TEMAS_DE_POLITICA = {
  pagamento: { titulo: 'Formas de pagamento', sinonimos: ['pagamento', 'pagar', 'pix', 'boleto', 'cartao', 'credito', 'debito', 'parcel', 'juros', 'a vista', 'aceitam'],
    perguntas: ['quais formas de pagamento vocês aceitam', 'posso pagar no pix', 'vocês parcelam no cartão'] },
  frete: { titulo: 'Frete e entrega', sinonimos: ['frete', 'entrega', 'entregam', 'correios', 'sedex', 'pac', 'transportadora', 'retirada', 'gratis'],
    perguntas: ['quanto custa o frete', 'vocês entregam na minha cidade', 'o frete é grátis'] },
  prazo: { titulo: 'Prazo de preparação e postagem', sinonimos: ['prazo', 'postagem', 'postam', 'despach', 'envio', 'enviam', 'quando chega', 'demora'],
    perguntas: ['qual o prazo de envio', 'em quantos dias vocês postam', 'quando meu pedido chega'] },
  trocas: { titulo: 'Trocas e devoluções', sinonimos: ['troca', 'trocar', 'devolu', 'devolver', 'arrependimento', 'defeito'],
    perguntas: ['como faço uma troca', 'posso devolver o produto', 'qual o prazo para troca'] },
  cancelamento: { titulo: 'Cancelamento e reembolso', sinonimos: ['cancel', 'reembols', 'estorn', 'dinheiro de volta'],
    perguntas: ['como cancelo meu pedido', 'quero meu dinheiro de volta', 'quando sai o reembolso'] },
  promocoes: { titulo: 'Promoções e descontos', sinonimos: ['promoc', 'desconto', 'cupo', 'liquidacao', 'black friday', 'oferta'],
    perguntas: ['tem cupom de desconto', 'vocês têm promoção', 'qual o desconto à vista'] },
  atendimento: { titulo: 'Horário de atendimento', sinonimos: ['horario', 'atendimento', 'abre', 'fecha', 'funciona', 'sabado', 'domingo', 'feriado'],
    perguntas: ['qual o horário de atendimento', 'vocês abrem no sábado', 'até que horas atendem'] },
} as const;
export type TemaDePolitica = keyof typeof TEMAS_DE_POLITICA;
const NOMES_DE_TEMA = Object.keys(TEMAS_DE_POLITICA) as [TemaDePolitica, ...TemaDePolitica[]];

const textoCurto = (max: number) => z.string().trim().max(max);
const lista = (max: number, tamanho: number) => z.array(z.string().trim().min(1).max(tamanho)).max(max);

export const TomSchema = z.object({
  preset: z.enum(['acolhedor', 'profissional', 'descontraido', 'objetivo', 'personalizado']),
  /** 1 = bem informal, 5 = bem formal. */
  formalidade: z.number().int().min(1).max(5),
  tamanho: z.enum(['curta', 'media', 'detalhada']),
  emojis: z.enum(['nunca', 'pouco', 'livre']),
  tratamento: z.enum(['voce', 'senhor']),
  /** Preferências da loja em texto livre. Nunca substituem as regras de segurança. */
  instrucoesExtras: textoCurto(800),
  /** Palavras ou expressões que o assistente não deve usar. */
  evitar: lista(20, 40),
});
export type Tom = z.infer<typeof TomSchema>;

/** Botões de tom: um clique preenche tudo; mexer em qualquer ajuste vira "personalizado". */
export const PRESETS_DE_TOM: Readonly<Record<Exclude<Tom['preset'], 'personalizado'>, { readonly nome: string; readonly descricao: string; readonly exemplo: string;
  readonly valores: Omit<Tom, 'preset' | 'instrucoesExtras' | 'evitar'> }>> = {
  acolhedor: { nome: 'Acolhedor', descricao: 'Caloroso e próximo, sem exagero.',
    exemplo: 'Oi! Que bom te ver por aqui 😊 O Portal de Luz custa R$ 39,90 e temos em estoque. Quer que eu te conte mais sobre o aroma?',
    valores: { formalidade: 2, tamanho: 'media', emojis: 'pouco', tratamento: 'voce' } },
  profissional: { nome: 'Profissional', descricao: 'Cordial e formal, bom para atacado e B2B.',
    exemplo: 'Olá. O Portal de Luz custa R$ 39,90 e está disponível em estoque. Posso ajudar com mais alguma informação?',
    valores: { formalidade: 4, tamanho: 'media', emojis: 'nunca', tratamento: 'senhor' } },
  descontraido: { nome: 'Descontraído', descricao: 'Leve e informal, como conversa entre amigos.',
    exemplo: 'Opa! O Portal de Luz sai por R$ 39,90 e tem sim ✨ Bora escolher o seu?',
    valores: { formalidade: 1, tamanho: 'curta', emojis: 'livre', tratamento: 'voce' } },
  objetivo: { nome: 'Rápido e direto', descricao: 'Respostas curtas, só o essencial.',
    exemplo: 'Portal de Luz: R$ 39,90, disponível.',
    valores: { formalidade: 3, tamanho: 'curta', emojis: 'nunca', tratamento: 'voce' } },
};

const PoliticaSchema = z.discriminatedUnion('situacao', [
  z.object({ tema: z.enum(NOMES_DE_TEMA), situacao: z.literal('confirmada'), texto: z.string().trim().min(10).max(1500),
    aprovadoPor: z.string().trim().min(3).max(120), aprovadoEm: z.string().datetime({ offset: true }), versao: z.number().int().positive() }),
  /** Pendente: ainda não respondida. Indisponível: a loja não quer que o assistente fale do tema. */
  z.object({ tema: z.enum(NOMES_DE_TEMA), situacao: z.enum(['pendente', 'indisponivel']), texto: z.null(),
    aprovadoPor: z.null(), aprovadoEm: z.null(), versao: z.number().int().positive() }),
]);
export type PoliticaConfigurada = z.infer<typeof PoliticaSchema>;

const LinhaSchema = z.object({
  nome: z.string().trim().min(2).max(80),
  categoria: textoCurto(60),
  descricao: z.string().trim().min(10).max(800),
  sintese: textoCurto(160),
  perfilAromatico: textoCurto(160),
  essencias: textoCurto(160),
  palavrasChave: lista(30, 40),
});

export const ConfiguracaoDoAssistenteSchema = z.object({
  versao: z.literal(1),
  ativo: z.boolean(),
  modelo: z.enum(CATALOGO_DE_MODELOS.map((m) => m.id) as [string, ...string[]]),
  identidade: z.object({
    nomeDaMarca: z.string().trim().min(2).max(80),
    /** Primeira linha de toda resposta: o cliente precisa saber que fala com um assistente automático. */
    apresentacao: z.string().trim().min(5).max(120),
  }),
  tom: TomSchema,
  permissoes: z.record(z.enum(NOMES_DE_PERMISSAO), z.boolean()),
  conhecimento: z.object({
    politicas: z.array(PoliticaSchema).max(NOMES_DE_TEMA.length)
      .refine((ps) => new Set(ps.map((p) => p.tema)).size === ps.length, 'Tema de política repetido.'),
    linhas: z.array(LinhaSchema).max(50),
    /** Cuidados que a marca quer em toda resposta (ex.: "não prometer efeito terapêutico"). */
    cuidados: lista(15, 300),
    /** Trechos de nome de produto que o assistente não deve oferecer (ex.: "demo"). */
    produtosOcultos: lista(30, 60),
  }),
  canais: z.object({
    /**
     * Caixas do Chatwoot em que o assistente atende. Caixa de WhatsApp leva o
     * número dedicado: o assistente só atende se a sessão conectada for
     * exatamente este número (nunca o número pessoal do dono).
     */
    inboxes: z.array(z.object({ id: z.number().int().positive(), numeroWhatsApp: z.string().regex(/^\d{12,15}$/u).nullable() }).strict()).max(8)
      .refine((xs) => new Set(xs.map((x) => x.id)).size === xs.length, 'Caixa repetida.'),
    limiteDiario: z.number().int().min(1).max(100),
  }),
}).strict();
export type ConfiguracaoDoAssistente = z.infer<typeof ConfiguracaoDoAssistenteSchema>;

/** Ponto de partida de toda organização nova: desligado, conservador, tudo pendente. */
export function configuracaoPadrao(nomeDaMarca: string): ConfiguracaoDoAssistente {
  const marca = nomeDaMarca.trim().slice(0, 80) || 'Loja';
  return {
    versao: 1,
    ativo: false,
    modelo: 'claude-haiku-5-5',
    identidade: { nomeDaMarca: marca, apresentacao: `Assistente virtual da ${marca}`.slice(0, 120) },
    tom: { preset: 'acolhedor', ...PRESETS_DE_TOM.acolhedor.valores, instrucoesExtras: '', evitar: [] },
    permissoes: { catalogo: true, linhas: true, politicas: true, conversaLivre: true, pedidos: false, trocas: false },
    conhecimento: {
      politicas: NOMES_DE_TEMA.map((tema) => ({ tema, situacao: 'pendente' as const, texto: null, aprovadoPor: null, aprovadoEm: null, versao: 1 })),
      linhas: [], cuidados: [], produtosOcultos: [],
    },
    canais: { inboxes: [], limiteDiario: 100 },
  };
}

export function aplicarPresetDeTom(tom: Tom, preset: keyof typeof PRESETS_DE_TOM): Tom {
  return { ...tom, ...PRESETS_DE_TOM[preset].valores, preset };
}

/** Permissão vale só se existir, estiver disponível e ligada. Encaminhar para a equipe é sempre permitido. */
export function temPermissao(config: Pick<ConfiguracaoDoAssistente, 'permissoes'>, permissao: Permissao): boolean {
  return PERMISSOES[permissao].disponivel && config.permissoes[permissao] === true;
}

export function ferramentasPermitidas(config: Pick<ConfiguracaoDoAssistente, 'permissoes'>): ReadonlySet<NomeDaFerramenta> {
  const nomes = NOMES_DE_PERMISSAO.flatMap((p) => {
    const ferramenta = PERMISSOES[p].ferramenta;
    return ferramenta !== null && temPermissao(config, p) ? [ferramenta] : [];
  });
  return new Set(nomes);
}

/** O que impede o assistente de ligar; vazio quer dizer pronto. Mostrado na tela como checklist. */
export function pendenciasParaAtivar(config: ConfiguracaoDoAssistente, temChave: boolean): string[] {
  const faltas: string[] = [];
  if (!temChave) faltas.push('Cadastre e teste a chave de API do modelo escolhido.');
  if (config.canais.inboxes.length === 0) faltas.push('Escolha pelo menos um canal de atendimento.');
  if (!NOMES_DE_PERMISSAO.some((p) => temPermissao(config, p))) faltas.push('Dê pelo menos uma permissão ao assistente.');
  return faltas;
}

/**
 * Quem aprovou e quando vem do servidor, nunca da tela. Política que passou a
 * confirmada ou teve o texto mudado recebe o ator e a hora deste salvamento e
 * sobe de versão; o que não mudou mantém a aprovação anterior.
 */
export function carimbarAprovacoes(anterior: ConfiguracaoDoAssistente | null, nova: ConfiguracaoDoAssistente,
  atorId: string, agora: Date): ConfiguracaoDoAssistente {
  const antes = new Map((anterior?.conhecimento.politicas ?? []).map((p) => [p.tema, p]));
  const politicas = nova.conhecimento.politicas.map((p): PoliticaConfigurada => {
    const velha = antes.get(p.tema);
    const versao = (velha?.versao ?? 0) + (velha && velha.situacao === p.situacao && velha.texto === p.texto ? 0 : 1);
    if (p.situacao !== 'confirmada') return { ...p, texto: null, aprovadoPor: null, aprovadoEm: null, versao: Math.max(versao, 1) };
    if (velha?.situacao === 'confirmada' && velha.texto === p.texto) return velha;
    return { ...p, aprovadoPor: atorId, aprovadoEm: agora.toISOString(), versao: Math.max(versao, 1) };
  });
  return { ...nova, conhecimento: { ...nova.conhecimento, politicas } };
}
