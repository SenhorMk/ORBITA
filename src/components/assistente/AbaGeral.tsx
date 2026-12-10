'use client';

import { useState } from 'react';
import { KeyRound, Radio, Sparkles } from 'lucide-react';

import type { AuthenticatedFetch } from '@/components/organizacao/useOrganizationPanel';
import type { ConfiguracaoDoAssistente } from '@/services/sac/assistente/configuracao/configuracao';
import type { ChaveSalva } from '@/services/sac/assistente/configuracao/servicoDaConfiguracao';
import { Ajuda, Cartao, lerJson, MOTIVOS, SELOS, type Leitura } from './comum';

export function AbaGeral({ leitura, rascunho, editar, bloqueado, fetchWithAuth, aoMudarChave, ligar }: {
  leitura: Leitura; rascunho: ConfiguracaoDoAssistente; editar: (f: (c: ConfiguracaoDoAssistente) => ConfiguracaoDoAssistente) => void;
  bloqueado: boolean; fetchWithAuth: AuthenticatedFetch; aoMudarChave: (c: ChaveSalva) => void; ligar: (ativo: boolean) => void;
}) {
  const { opcoes, chave, pendencias } = leitura;
  const modelo = opcoes.modelos.find((m) => m.id === rascunho.modelo);
  const provedor = modelo?.provedor ?? 'anthropic';
  const [novaChave, setNovaChave] = useState('');
  const [testando, setTestando] = useState(false);
  const [erroDaChave, setErroDaChave] = useState<string | null>(null);

  async function enviarChave() {
    setTestando(true); setErroDaChave(null);
    try {
      const resposta = await fetchWithAuth('/api/assistente/atendimento/chave', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provedor, chave: novaChave }) });
      const corpo = await lerJson<{ chave: ChaveSalva }>(resposta);
      if (!corpo.success || corpo.chave === undefined) { setErroDaChave(MOTIVOS[corpo.motivo ?? ''] ?? MOTIVOS.indisponivel); return; }
      setNovaChave('');
      aoMudarChave(corpo.chave);
    } finally { setTestando(false); }
  }

  async function removerChave() {
    const resposta = await fetchWithAuth('/api/assistente/atendimento/chave', { method: 'DELETE' });
    if ((await lerJson(resposta)).success) aoMudarChave(null);
  }

  const chaveDoModelo = chave !== null && chave.provedor === provedor;
  return (
    <div className="flex flex-col" style={{ gap: 12 }}>
      <Cartao titulo={leitura.config.ativo ? 'Assistente ligado' : 'Assistente desligado'} icone={<Radio className="w-4 h-4" aria-hidden />}
        acao={<button type="button" className="orbita-acao" disabled={bloqueado || (!leitura.config.ativo && pendencias.length > 0)}
          onClick={() => ligar(!leitura.config.ativo)}>{leitura.config.ativo ? 'Desligar' : 'Ligar assistente'}</button>}>
        {pendencias.length > 0 && !leitura.config.ativo ? (
          <ul className="m-0 text-xs" style={{ paddingLeft: 18, color: 'var(--txt2)' }}>{pendencias.map((p) => <li key={p}>{p}</li>)}</ul>
        ) : <Ajuda>{leitura.config.ativo ? 'Respondendo nos canais escolhidos.' : 'Tudo pronto. Ligue quando quiser.'} Mudanças salvas valem em até 1 minuto.</Ajuda>}
      </Cartao>

      <Cartao titulo="Modelo de IA" icone={<Sparkles className="w-4 h-4" aria-hidden />}>
        <div className="grid" style={{ gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
          {opcoes.modelos.map((m) => {
            const escolhido = m.id === rascunho.modelo;
            return (
              <button key={m.id} type="button" disabled={bloqueado} aria-pressed={escolhido} onClick={() => editar((c) => ({ ...c, modelo: m.id }))}
                className="flex flex-col text-left cursor-pointer" style={{ gap: 4, padding: 12, borderRadius: 14,
                  border: `1px solid ${escolhido ? 'var(--txt)' : 'var(--line)'}`, background: escolhido ? 'var(--chip)' : 'transparent' }}>
                <span className="flex items-center justify-between" style={{ gap: 6 }}>
                  <strong className="text-xs" style={{ color: 'var(--txt)' }}>{m.nome}</strong>
                  <span className="orbita-eyebrow">{SELOS[m.selo] ?? m.selo}</span>
                </span>
                <span className="text-[11px]" style={{ color: 'var(--txt2)' }}>{m.resumo}</span>
                <span className="text-[11px]" style={{ color: 'var(--txt3)' }}>
                  {m.custoPorMilMensagens === 0 ? 'Sem custo dentro do limite grátis' : `≈ US$ ${m.custoPorMilMensagens.toFixed(2)} a cada 1.000 mensagens`}
                </span>
              </button>
            );
          })}
        </div>
      </Cartao>

      <Cartao titulo={`Chave de API — ${opcoes.provedores[provedor].nome}`} icone={<KeyRound className="w-4 h-4" aria-hidden />}>
        {chaveDoModelo ? (
          <div className="flex items-center justify-between flex-wrap" style={{ gap: 8 }}>
            <span className="text-xs" style={{ color: 'var(--txt2)' }}>
              Chave terminada em <code>{chave.final}</code> — {chave.situacao === 'valida' ? 'testada e funcionando' : 'ainda não testada'}
            </span>
            <button type="button" className="orbita-acao" disabled={bloqueado} onClick={() => void removerChave()}>Remover chave</button>
          </div>
        ) : (
          <>
            {chave !== null && <Ajuda>A chave salva é de outro provedor ({opcoes.provedores[chave.provedor].nome}). Cadastre uma do provedor deste modelo.</Ajuda>}
            <Ajuda>
              Crie a chave em <a href={opcoes.provedores[provedor].ondeCriarChave} target="_blank" rel="noreferrer">{opcoes.provedores[provedor].ondeCriarChave}</a>.
              Ela fica guardada cifrada e nunca é mostrada de novo. O uso é cobrado direto na sua conta do provedor.
            </Ajuda>
            <div className="flex flex-wrap" style={{ gap: 8 }}>
              <input type="password" autoComplete="off" className="orbita-campo orbita-campo--mono" style={{ flex: '1 1 280px' }} aria-label="Chave de API"
                placeholder="Cole a chave aqui" value={novaChave} disabled={bloqueado || testando} onChange={(e) => setNovaChave(e.target.value)} />
              <button type="button" className="orbita-acao" disabled={bloqueado || testando || novaChave.trim().length < 10} onClick={() => void enviarChave()}>
                {testando ? 'Testando…' : 'Testar e salvar'}
              </button>
            </div>
            {erroDaChave && <p role="alert" className="text-xs m-0" style={{ color: 'var(--danger)' }}>{erroDaChave}</p>}
          </>
        )}
      </Cartao>
    </div>
  );
}
