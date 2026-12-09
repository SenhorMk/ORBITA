'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bot } from 'lucide-react';

import { AbasDeVisao } from '@/components/ui/AbasDeVisao';
import { EstadoCarregando } from '@/components/ui/estados';
import type { AuthenticatedFetch } from '@/components/organizacao/useOrganizationPanel';
import type { ConfiguracaoDoAssistente } from '@/services/sac/assistente/configuracao/configuracao';
import { Ajuda, lerJson, MOTIVOS, type Leitura } from './comum';
import { AbaGeral } from './AbaGeral';
import { AbaTom } from './AbaTom';
import { AbaCanais, AbaConhecimento, AbaPermissoes } from './AbasDeRegras';

/**
 * Aba Assistente: o cliente configura o próprio atendente virtual sem sair do
 * ORBITA. Modelo e chave de API, tom (com presets), permissões (o que o
 * assistente pode consultar), conhecimento (políticas aprovadas e linhas de
 * produto) e canais. A chave só vai para o servidor; a tela nunca a recebe de volta.
 */

type Aba = 'geral' | 'tom' | 'permissoes' | 'conhecimento' | 'canais';
const ABAS: ReadonlyArray<{ readonly id: Aba; readonly rotulo: string }> = [
  { id: 'geral', rotulo: 'Geral' }, { id: 'tom', rotulo: 'Tom de voz' }, { id: 'permissoes', rotulo: 'Permissões' },
  { id: 'conhecimento', rotulo: 'Conhecimento' }, { id: 'canais', rotulo: 'Canais' },
];

export function AssistentePanel({ fetchWithAuth, podeGerir }: { readonly fetchWithAuth: AuthenticatedFetch; readonly podeGerir: boolean }) {
  const [leitura, setLeitura] = useState<Leitura | null>(null);
  const [rascunho, setRascunho] = useState<ConfiguracaoDoAssistente | null>(null);
  const [aba, setAba] = useState<Aba>('geral');
  const [aviso, setAviso] = useState<{ tipo: 'erro' | 'ok'; texto: string; detalhes?: string[] } | null>(null);
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    const resposta = await fetchWithAuth('/api/assistente/atendimento');
    const corpo = await lerJson<Leitura>(resposta);
    if (!corpo.success || !corpo.config || !corpo.opcoes) { setAviso({ tipo: 'erro', texto: MOTIVOS[corpo.motivo ?? ''] ?? MOTIVOS.indisponivel }); return; }
    const lido: Leitura = { config: corpo.config, versao: corpo.versao ?? 0, chave: corpo.chave ?? null, pendencias: corpo.pendencias ?? [], opcoes: corpo.opcoes };
    setLeitura(lido);
    setRascunho(lido.config);
  }, [fetchWithAuth]);

  useEffect(() => {
    // Disparada e esquecida: nada é gravado durante o efeito, só depois da resposta do servidor.
    void (async () => { await carregar(); })();
  }, [carregar]);

  const alterado = useMemo(() => leitura !== null && JSON.stringify(leitura.config) !== JSON.stringify(rascunho), [leitura, rascunho]);
  const editar = useCallback((mudar: (c: ConfiguracaoDoAssistente) => ConfiguracaoDoAssistente) => setRascunho((c) => (c ? mudar(c) : c)), []);

  async function salvar(config = rascunho) {
    if (!leitura || !config) return;
    setSalvando(true); setAviso(null);
    try {
      const resposta = await fetchWithAuth('/api/assistente/atendimento', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config, versaoEsperada: leitura.versao }) });
      const corpo = await lerJson<Pick<Leitura, 'config' | 'versao' | 'pendencias'>>(resposta);
      if (!corpo.success || !corpo.config || corpo.versao === undefined) {
        setAviso({ tipo: 'erro', texto: MOTIVOS[corpo.motivo ?? ''] ?? MOTIVOS.indisponivel, detalhes: corpo.detalhes }); return;
      }
      setLeitura({ ...leitura, config: corpo.config, versao: corpo.versao, pendencias: corpo.pendencias ?? [] });
      setRascunho(corpo.config);
      setAviso({ tipo: 'ok', texto: 'Configuração salva. O assistente passa a usar em até 1 minuto.' });
    } finally { setSalvando(false); }
  }

  if (!leitura || !rascunho) {
    return aviso ? <p role="alert" className="text-xs" style={{ color: 'var(--danger)' }}>{aviso.texto}</p> : <EstadoCarregando mensagem="Carregando o assistente" />;
  }
  const { opcoes } = leitura;
  const bloqueado = !podeGerir || salvando;

  return (
    <div className="flex flex-col min-w-0" style={{ gap: 14 }}>
      <header className="flex items-center justify-between flex-wrap" style={{ gap: 12 }}>
        <div className="flex items-center" style={{ gap: 10 }}>
          <Bot className="w-5 h-5" aria-hidden style={{ color: 'var(--txt2)' }} />
          <div>
            <h1 className="m-0" style={{ font: '600 17px/1.2 var(--font-archivo), sans-serif', color: 'var(--txt)' }}>Assistente de atendimento</h1>
            <Ajuda>Responde seus clientes no WhatsApp e no site com os dados do seu ERP, no seu tom e só com o que você permitir.</Ajuda>
          </div>
        </div>
        <div className="flex items-center" style={{ gap: 8 }}>
          {alterado && <span className="text-[11px]" style={{ color: 'var(--warning)' }}>Alterações não salvas</span>}
          <button type="button" className="orbita-acao" disabled={bloqueado || !alterado} onClick={() => setRascunho(leitura.config)}>Descartar</button>
          <button type="button" className="orbita-acao" disabled={bloqueado || !alterado} onClick={() => void salvar()}>{salvando ? 'Salvando…' : 'Salvar'}</button>
        </div>
      </header>

      {aviso && (
        <div role={aviso.tipo === 'erro' ? 'alert' : 'status'} className="text-xs" style={{ color: aviso.tipo === 'erro' ? 'var(--danger)' : 'var(--success)' }}>
          {aviso.texto}
          {aviso.detalhes?.length ? <ul className="m-0" style={{ paddingLeft: 18 }}>{aviso.detalhes.map((d) => <li key={d}>{d}</li>)}</ul> : null}
        </div>
      )}
      {!podeGerir && <Ajuda>Você pode ver a configuração, mas só o dono ou um administrador pode alterar.</Ajuda>}

      <AbasDeVisao rotulo="Seções do assistente" ativa={aba} onMudar={setAba} abas={ABAS} />

      {aba === 'geral' && <AbaGeral leitura={leitura} rascunho={rascunho} editar={editar} bloqueado={bloqueado}
        fetchWithAuth={fetchWithAuth} aoMudarChave={(chave) => { setLeitura({ ...leitura, chave }); void carregar(); }}
        ligar={(ativo) => void salvar({ ...rascunho, ativo })} />}
      {aba === 'tom' && <AbaTom tom={rascunho.tom} presets={opcoes.presets} bloqueado={bloqueado}
        mudar={(tom) => editar((c) => ({ ...c, tom }))} identidade={rascunho.identidade}
        mudarIdentidade={(identidade) => editar((c) => ({ ...c, identidade }))} />}
      {aba === 'permissoes' && <AbaPermissoes rascunho={rascunho} opcoes={opcoes} bloqueado={bloqueado} editar={editar} />}
      {aba === 'conhecimento' && <AbaConhecimento rascunho={rascunho} opcoes={opcoes} bloqueado={bloqueado} editar={editar} />}
      {aba === 'canais' && <AbaCanais rascunho={rascunho} bloqueado={bloqueado} editar={editar} />}
    </div>
  );
}
