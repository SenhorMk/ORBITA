'use client';

import { useState } from 'react';
import { BookOpen, Radio, ShieldCheck } from 'lucide-react';

import { AbasDeVisao } from '@/components/ui/AbasDeVisao';
import type { ConfiguracaoDoAssistente, Permissao, TemaDePolitica } from '@/services/sac/assistente/configuracao/configuracao';
import { Ajuda, Cartao, type Opcoes } from './comum';

export function AbaPermissoes({ rascunho, opcoes, bloqueado, editar }: {
  rascunho: ConfiguracaoDoAssistente; opcoes: Opcoes; bloqueado: boolean; editar: (f: (c: ConfiguracaoDoAssistente) => ConfiguracaoDoAssistente) => void;
}) {
  return (
    <Cartao titulo="O que o assistente pode fazer" icone={<ShieldCheck className="w-4 h-4" aria-hidden />}>
      <Ajuda>Cada permissão libera uma ferramenta. Sem a permissão, o assistente nem recebe aquele dado. Passar a conversa para a equipe é sempre permitido.</Ajuda>
      {(Object.entries(opcoes.permissoes) as Array<[Permissao, Opcoes['permissoes'][Permissao]]>).map(([id, p]) => (
        <label key={id} className="flex items-start" style={{ gap: 10, padding: '8px 0', borderTop: '1px solid var(--line)', opacity: p.disponivel ? 1 : 0.55 }}>
          <input type="checkbox" disabled={bloqueado || !p.disponivel} checked={p.disponivel && rascunho.permissoes[id] === true}
            onChange={(e) => editar((c) => ({ ...c, permissoes: { ...c.permissoes, [id]: e.target.checked } }))} style={{ marginTop: 2 }} />
          <span className="text-xs font-semibold" style={{ color: 'var(--txt)' }}>
            {p.nome}{p.disponivel ? '' : ' (em breve)'}
            <span className="block text-[11px] font-normal" style={{ color: 'var(--txt3)', marginTop: 2 }}>{p.descricao}</span>
          </span>
        </label>
      ))}
    </Cartao>
  );
}

export function AbaConhecimento({ rascunho, opcoes, bloqueado, editar }: {
  rascunho: ConfiguracaoDoAssistente; opcoes: Opcoes; bloqueado: boolean; editar: (f: (c: ConfiguracaoDoAssistente) => ConfiguracaoDoAssistente) => void;
}) {
  const { conhecimento } = rascunho;
  const mudarConhecimento = (parcial: Partial<ConfiguracaoDoAssistente['conhecimento']>) => editar((c) => ({ ...c, conhecimento: { ...c.conhecimento, ...parcial } }));
  const politica = (tema: TemaDePolitica) => conhecimento.politicas.find((p) => p.tema === tema);
  const mudarPolitica = (tema: TemaDePolitica, situacao: 'confirmada' | 'pendente' | 'indisponivel', texto: string | null) => mudarConhecimento({
    politicas: conhecimento.politicas.map((p) => p.tema !== tema ? p : situacao === 'confirmada'
      ? { tema, situacao, texto: texto ?? '', aprovadoPor: p.aprovadoPor ?? 'pendente', aprovadoEm: p.aprovadoEm ?? new Date().toISOString(), versao: p.versao }
      : { tema, situacao, texto: null, aprovadoPor: null, aprovadoEm: null, versao: p.versao }),
  });
  return (
    <div className="flex flex-col" style={{ gap: 12 }}>
      <Cartao titulo="Políticas da loja" icone={<BookOpen className="w-4 h-4" aria-hidden />}>
        <Ajuda>O assistente só afirma o que estiver aprovado aqui. Tema sem resposta vai para a equipe. Ao salvar, fica registrado quem aprovou e quando.</Ajuda>
        {(Object.entries(opcoes.temas) as Array<[TemaDePolitica, Opcoes['temas'][TemaDePolitica]]>).map(([tema, t]) => {
          const p = politica(tema);
          const situacao = p?.situacao ?? 'pendente';
          return (
            <div key={tema} className="flex flex-col" style={{ gap: 6, paddingTop: 10, borderTop: '1px solid var(--line)' }}>
              <div className="flex items-center justify-between flex-wrap" style={{ gap: 8 }}>
                <strong className="text-xs" style={{ color: 'var(--txt)' }}>{t.titulo}</strong>
                <AbasDeVisao rotulo={t.titulo} ativa={situacao} onMudar={(s) => mudarPolitica(tema, s, p?.texto ?? '')}
                  abas={[{ id: 'confirmada', rotulo: 'Responder' }, { id: 'pendente', rotulo: 'Ainda não sei' }, { id: 'indisponivel', rotulo: 'Não falar disso' }]} />
              </div>
              {situacao === 'confirmada' && (
                <textarea className="orbita-campo" rows={2} maxLength={1500} disabled={bloqueado} value={p?.texto ?? ''}
                  placeholder={`Ex.: resposta para "${t.exemplos[0]}"`} onChange={(e) => mudarPolitica(tema, 'confirmada', e.target.value)} />
              )}
            </div>
          );
        })}
      </Cartao>

      <Cartao titulo="Cuidados em toda resposta" icone={<ShieldCheck className="w-4 h-4" aria-hidden />}>
        <textarea className="orbita-campo" rows={3} disabled={bloqueado} value={conhecimento.cuidados.join('\n')}
          placeholder={'Um por linha. Ex.: "Não prometer efeito terapêutico"'}
          onChange={(e) => mudarConhecimento({ cuidados: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 15) })} />
      </Cartao>

      <Cartao titulo="Produtos que o assistente não oferece" icone={<BookOpen className="w-4 h-4" aria-hidden />}>
        <Ajuda>Trechos do nome, separados por vírgula (ex.: demo, amostra). O resto do catálogo do ERP aparece normalmente.</Ajuda>
        <input className="orbita-campo" disabled={bloqueado} value={conhecimento.produtosOcultos.join(', ')}
          onChange={(e) => mudarConhecimento({ produtosOcultos: e.target.value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 30) })} />
      </Cartao>
    </div>
  );
}

export function AbaCanais({ rascunho, bloqueado, editar }: {
  rascunho: ConfiguracaoDoAssistente; bloqueado: boolean; editar: (f: (c: ConfiguracaoDoAssistente) => ConfiguracaoDoAssistente) => void;
}) {
  const { canais } = rascunho;
  const mudarCanais = (parcial: Partial<ConfiguracaoDoAssistente['canais']>) => editar((c) => ({ ...c, canais: { ...c.canais, ...parcial } }));
  const [novaCaixa, setNovaCaixa] = useState('');
  return (
    <Cartao titulo="Onde o assistente atende" icone={<Radio className="w-4 h-4" aria-hidden />}>
      <Ajuda>Informe o número da caixa de entrada do Chatwoot. Em caixa de WhatsApp, informe o número dedicado com DDI e DDD: o assistente só responde quando a sessão conectada for exatamente esse número, nunca um número pessoal.</Ajuda>
      {canais.inboxes.map((caixa) => (
        <div key={caixa.id} className="flex items-center flex-wrap" style={{ gap: 8, paddingTop: 8, borderTop: '1px solid var(--line)' }}>
          <strong className="text-xs" style={{ color: 'var(--txt)', minWidth: 80 }}>Caixa {caixa.id}</strong>
          <input className="orbita-campo orbita-campo--mono" style={{ flex: '1 1 200px' }} disabled={bloqueado} inputMode="numeric"
            placeholder="WhatsApp dedicado (opcional), ex.: 5551999990888" value={caixa.numeroWhatsApp ?? ''} aria-label={`WhatsApp da caixa ${caixa.id}`}
            onChange={(e) => { const digitos = e.target.value.replace(/\D/gu, '').slice(0, 15);
              mudarCanais({ inboxes: canais.inboxes.map((x) => x.id === caixa.id ? { ...x, numeroWhatsApp: digitos || null } : x) }); }} />
          <button type="button" className="orbita-acao" disabled={bloqueado} onClick={() => mudarCanais({ inboxes: canais.inboxes.filter((x) => x.id !== caixa.id) })}>Remover</button>
        </div>
      ))}
      <div className="flex flex-wrap" style={{ gap: 8 }}>
        <input className="orbita-campo orbita-campo--mono" style={{ width: 160 }} inputMode="numeric" placeholder="Nº da caixa" aria-label="Número da caixa"
          disabled={bloqueado || canais.inboxes.length >= 8} value={novaCaixa} onChange={(e) => setNovaCaixa(e.target.value.replace(/\D/gu, '').slice(0, 9))} />
        <button type="button" className="orbita-acao" disabled={bloqueado || !novaCaixa || canais.inboxes.some((x) => x.id === Number(novaCaixa))}
          onClick={() => { mudarCanais({ inboxes: [...canais.inboxes, { id: Number(novaCaixa), numeroWhatsApp: null }] }); setNovaCaixa(''); }}>Adicionar caixa</button>
      </div>
      <label className="flex flex-col" style={{ gap: 6, paddingTop: 8, borderTop: '1px solid var(--line)' }}>
        <span className="orbita-eyebrow">Limite de respostas por dia</span>
        <input type="number" min={1} max={100} className="orbita-campo" style={{ width: 160 }} disabled={bloqueado} value={canais.limiteDiario}
          onChange={(e) => mudarCanais({ limiteDiario: Math.max(1, Math.min(100, Number(e.target.value) || 1)) })} />
        <Ajuda>Protege sua conta do provedor contra gasto inesperado. Ao atingir o limite, as conversas vão para a equipe.</Ajuda>
      </label>
    </Cartao>
  );
}
