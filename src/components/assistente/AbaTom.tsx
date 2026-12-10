'use client';

import { Bot, MessageCircle, Sparkles } from 'lucide-react';

import type { ConfiguracaoDoAssistente, Tom } from '@/services/sac/assistente/configuracao/configuracao';
import { Ajuda, Cartao, Escolha, type Opcoes, type PresetId } from './comum';

const FORMALIDADE = ['Bem informal', 'Informal', 'Equilibrado', 'Formal', 'Bem formal'];

export function AbaTom({ tom, presets, bloqueado, mudar, identidade, mudarIdentidade }: {
  tom: Tom; presets: Opcoes['presets']; bloqueado: boolean; mudar: (t: Tom) => void;
  identidade: ConfiguracaoDoAssistente['identidade']; mudarIdentidade: (i: ConfiguracaoDoAssistente['identidade']) => void;
}) {
  const ajustar = (parcial: Partial<Tom>) => mudar({ ...tom, ...parcial, preset: 'personalizado' });
  const exemplo = tom.preset !== 'personalizado' ? presets[tom.preset].exemplo : null;
  return (
    <div className="flex flex-col" style={{ gap: 12 }}>
      <Cartao titulo="Comece por um estilo" icone={<MessageCircle className="w-4 h-4" aria-hidden />}>
        <div className="grid" style={{ gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
          {(Object.entries(presets) as Array<[PresetId, Opcoes['presets'][PresetId]]>).map(([id, p]) => (
            <button key={id} type="button" disabled={bloqueado} aria-pressed={tom.preset === id}
              onClick={() => mudar({ ...tom, ...p.valores, preset: id })} className="flex flex-col text-left cursor-pointer"
              style={{ gap: 4, padding: 12, borderRadius: 14, border: `1px solid ${tom.preset === id ? 'var(--txt)' : 'var(--line)'}`,
                background: tom.preset === id ? 'var(--chip)' : 'transparent' }}>
              <strong className="text-xs" style={{ color: 'var(--txt)' }}>{p.nome}</strong>
              <span className="text-[11px]" style={{ color: 'var(--txt2)' }}>{p.descricao}</span>
            </button>
          ))}
        </div>
        {exemplo && (
          <div style={{ padding: 12, borderRadius: 14, background: 'var(--chip)' }}>
            <span className="orbita-eyebrow">Exemplo de resposta</span>
            <p className="text-xs m-0" style={{ color: 'var(--txt)', marginTop: 6 }}>{exemplo}</p>
          </div>
        )}
        {tom.preset === 'personalizado' && <Ajuda>Estilo personalizado: você ajustou os detalhes abaixo.</Ajuda>}
      </Cartao>

      <Cartao titulo="Ajuste fino" icone={<Sparkles className="w-4 h-4" aria-hidden />}>
        <Escolha rotulo="Formalidade" valor={String(tom.formalidade)} onMudar={(v) => ajustar({ formalidade: Number(v) })}
          opcoes={FORMALIDADE.map((rotulo, i) => ({ id: String(i + 1), rotulo }))} />
        <Escolha rotulo="Tamanho das respostas" valor={tom.tamanho} onMudar={(tamanho) => ajustar({ tamanho })}
          opcoes={[{ id: 'curta', rotulo: 'Curtas' }, { id: 'media', rotulo: 'Médias' }, { id: 'detalhada', rotulo: 'Detalhadas' }]} />
        <Escolha rotulo="Emojis" valor={tom.emojis} onMudar={(emojis) => ajustar({ emojis })}
          opcoes={[{ id: 'nunca', rotulo: 'Nunca' }, { id: 'pouco', rotulo: 'Às vezes' }, { id: 'livre', rotulo: 'À vontade' }]} />
        <Escolha rotulo="Tratamento" valor={tom.tratamento} onMudar={(tratamento) => ajustar({ tratamento })}
          opcoes={[{ id: 'voce', rotulo: 'Você' }, { id: 'senhor', rotulo: 'O senhor / a senhora' }]} />
        <label className="flex flex-col" style={{ gap: 6 }}>
          <span className="orbita-eyebrow">Instruções da loja</span>
          <textarea className="orbita-campo" rows={3} maxLength={800} disabled={bloqueado} value={tom.instrucoesExtras}
            placeholder="Ex.: Sempre agradeça a preferência. Chame os produtos de rituais, não de itens."
            onChange={(e) => mudar({ ...tom, instrucoesExtras: e.target.value })} />
          <Ajuda>Muda o jeito de falar, não as regras: o assistente continua sem inventar preço, prazo ou política.</Ajuda>
        </label>
        <label className="flex flex-col" style={{ gap: 6 }}>
          <span className="orbita-eyebrow">Palavras a evitar (separe por vírgula)</span>
          <input className="orbita-campo" disabled={bloqueado} value={tom.evitar.join(', ')}
            onChange={(e) => mudar({ ...tom, evitar: e.target.value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20) })} />
        </label>
      </Cartao>

      <Cartao titulo="Identidade" icone={<Bot className="w-4 h-4" aria-hidden />}>
        <label className="flex flex-col" style={{ gap: 6 }}>
          <span className="orbita-eyebrow">Nome da marca</span>
          <input className="orbita-campo" maxLength={80} disabled={bloqueado} value={identidade.nomeDaMarca}
            onChange={(e) => mudarIdentidade({ ...identidade, nomeDaMarca: e.target.value })} />
        </label>
        <label className="flex flex-col" style={{ gap: 6 }}>
          <span className="orbita-eyebrow">Primeira linha de toda resposta</span>
          <input className="orbita-campo" maxLength={120} disabled={bloqueado} value={identidade.apresentacao}
            onChange={(e) => mudarIdentidade({ ...identidade, apresentacao: e.target.value })} />
          <Ajuda>O cliente precisa saber que está falando com um assistente automático.</Ajuda>
        </label>
      </Cartao>
    </div>
  );
}
