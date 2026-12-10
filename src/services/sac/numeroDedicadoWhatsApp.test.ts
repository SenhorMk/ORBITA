import { describe, expect, it, vi } from 'vitest';
import { criarVerificadorDoNumero, ehNumeroDedicado, lerTravaDoNumero } from './numeroDedicadoWhatsApp';

const DEDICADO = '5551900000888';
const PESSOAL = '5551911112222';
const ENV = {
  HAUX_BOT_WHATSAPP_INBOX: '2', HAUX_BOT_WHATSAPP_NUMERO: '+55 (51) 90000-0888',
  EVOLUTION_API_URL: 'http://orbita-evolution-api-1:8080/', EVOLUTION_INSTANCIA: 'haux-teste', EVOLUTION_API_KEY: 'chave-de-teste-123456',
};
const instancia = (numero: string, status = 'open') => ({ name: 'haux-teste', connectionStatus: status, ownerJid: `${numero}@s.whatsapp.net` });

function trava() {
  const lida = lerTravaDoNumero(ENV, [1, 2], 1);
  if (lida._tag !== 'Configurada') throw new Error('configuração de teste inválida');
  return lida.valor;
}

const respostaCom = (corpo: unknown, ok = true) => vi.fn(async () => ({ ok, json: async () => corpo }) as Response);

describe('trava do número dedicado do WhatsApp', () => {
  it('só o site: não precisa de trava', () => {
    expect(lerTravaDoNumero({}, [1], 1)).toEqual({ _tag: 'SemWhatsApp' });
  });

  it('inbox extra sem a trava configurada impede o bot de iniciar', () => {
    expect(lerTravaDoNumero({}, [1, 2], 1)._tag).toBe('Invalida');
  });

  it('inbox extra diferente da inbox do WhatsApp configurada também impede', () => {
    expect(lerTravaDoNumero(ENV, [1, 3], 1)).toEqual({ _tag: 'Invalida', campos: ['HAUX_BOT_INBOXES'] });
  });

  it('normaliza o número dedicado e a URL', () => {
    expect(trava()).toMatchObject({ HAUX_BOT_WHATSAPP_NUMERO: DEDICADO, EVOLUTION_API_URL: 'http://orbita-evolution-api-1:8080' });
  });

  it('aceita só o número dedicado, conectado, na instância certa', () => {
    expect(ehNumeroDedicado(instancia(DEDICADO), 'haux-teste', DEDICADO)).toBe(true);
    expect(ehNumeroDedicado(instancia(PESSOAL), 'haux-teste', DEDICADO)).toBe(false);
    expect(ehNumeroDedicado(instancia(DEDICADO, 'close'), 'haux-teste', DEDICADO)).toBe(false);
    expect(ehNumeroDedicado({ ...instancia(DEDICADO), name: 'outra' }, 'haux-teste', DEDICADO)).toBe(false);
    expect(ehNumeroDedicado({ name: 'haux-teste', connectionStatus: 'open' }, 'haux-teste', DEDICADO)).toBe(false);
  });

  it('número terminando igual mas diferente não passa (comparação exata)', () => {
    expect(ehNumeroDedicado(instancia('5511900000888'), 'haux-teste', DEDICADO)).toBe(false);
  });

  it('verificador: número pessoal conectado deixa a inbox parada', async () => {
    const fetchImpl = respostaCom([instancia(PESSOAL)]);
    expect(await criarVerificadorDoNumero(trava(), { fetchImpl })()).toBe(false);
  });

  it('verificador: Evolution fora do ar ou com erro falha fechado', async () => {
    const caiu = vi.fn(async () => { throw new Error('rede'); });
    expect(await criarVerificadorDoNumero(trava(), { fetchImpl: caiu as unknown as typeof fetch })()).toBe(false);
    expect(await criarVerificadorDoNumero(trava(), { fetchImpl: respostaCom({ erro: 1 }, false) })()).toBe(false);
  });

  it('verificador: confirma o dedicado, guarda por pouco tempo e volta a conferir depois', async () => {
    let agora = 0;
    const fetchImpl = respostaCom([instancia(DEDICADO)]);
    const verificar = criarVerificadorDoNumero(trava(), { fetchImpl, ttlMs: 30_000, agora: () => agora });
    expect(await verificar()).toBe(true);
    agora = 10_000;
    expect(await verificar()).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    agora = 40_000;
    await verificar();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[0]).toEqual([
      'http://orbita-evolution-api-1:8080/instance/fetchInstances?instanceName=haux-teste',
      expect.objectContaining({ headers: { apikey: 'chave-de-teste-123456' } }),
    ]);
  });

  it('verificador: resultado negativo não fica guardado (o número certo volta na hora)', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [instancia(PESSOAL)] })
      .mockResolvedValueOnce({ ok: true, json: async () => [instancia(DEDICADO)] });
    const verificar = criarVerificadorDoNumero(trava(), { fetchImpl: fetchImpl as unknown as typeof fetch, agora: () => 0 });
    expect(await verificar()).toBe(false);
    expect(await verificar()).toBe(true);
  });
});
