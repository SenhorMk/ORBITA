import { DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';

import { CACHE_DA_FOTO, R2ArmazenamentoDeImagem, VALIDADE_DO_ENVIO_R2_S, type ClienteR2 } from './armazenamentoDeImagemR2';

const CAMINHO = 'org-1/prod-1/abc.jpg';

function dubleDeCliente(sobrescrever: Partial<ClienteR2> = {}): ClienteR2 {
  return {
    send: vi.fn(async () => ({})),
    assinar: vi.fn(async (comando: PutObjectCommand | GetObjectCommand) => `https://r2.test/${comando.input.Key}?assinado`),
    ...sobrescrever,
  };
}

describe('R2ArmazenamentoDeImagem', () => {
  it('autoriza o envio com PUT pré-assinado e os cabeçalhos que entraram na assinatura', async () => {
    const cliente = dubleDeCliente();
    const r = await new R2ArmazenamentoDeImagem(cliente, 'fotos').autorizarUpload(CAMINHO);

    expect(r).toEqual({
      _tag: 'Autorizado',
      token: '',
      envio: {
        url: `https://r2.test/${CAMINHO}?assinado`,
        cabecalhos: { 'Content-Type': 'image/jpeg', 'Cache-Control': CACHE_DA_FOTO, 'If-None-Match': '*' },
      },
    });
    const [comando, validade] = vi.mocked(cliente.assinar).mock.calls[0];
    expect(comando).toBeInstanceOf(PutObjectCommand);
    expect(comando.input).toMatchObject({ Bucket: 'fotos', Key: CAMINHO, ContentType: 'image/jpeg', IfNoneMatch: '*' });
    expect(validade).toBe(VALIDADE_DO_ENVIO_R2_S);
  });

  it('recusa caminho sem extensão de imagem e falha de assinatura como Indisponivel', async () => {
    expect((await new R2ArmazenamentoDeImagem(dubleDeCliente(), 'fotos').autorizarUpload('org/prod/x.txt'))._tag)
      .toBe('Indisponivel');
    const quebrado = dubleDeCliente({ assinar: vi.fn(async () => { throw new Error('sem rede'); }) });
    expect((await new R2ArmazenamentoDeImagem(quebrado, 'fotos').autorizarUpload(CAMINHO))._tag).toBe('Indisponivel');
  });

  it('inspeciona pelo HEAD: presente, ausente (404) ou indisponível', async () => {
    const presente = dubleDeCliente({ send: vi.fn(async () => ({ ContentLength: 1234, ContentType: 'image/jpeg' })) });
    expect(await new R2ArmazenamentoDeImagem(presente, 'fotos').inspecionar(CAMINHO))
      .toEqual({ _tag: 'Presente', tamanho: 1234, tipo: 'image/jpeg' });
    expect(vi.mocked(presente.send).mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);

    const ausente = dubleDeCliente({ send: vi.fn(async () => { throw Object.assign(new Error('x'), { name: 'NotFound' }); }) });
    expect(await new R2ArmazenamentoDeImagem(ausente, 'fotos').inspecionar(CAMINHO)).toEqual({ _tag: 'Ausente' });

    const fora = dubleDeCliente({ send: vi.fn(async () => { throw new Error('timeout'); }) });
    expect((await new R2ArmazenamentoDeImagem(fora, 'fotos').inspecionar(CAMINHO))._tag).toBe('Indisponivel');
  });

  it('remove em lote e trata erro parcial como falha', async () => {
    const ok = dubleDeCliente();
    expect(await new R2ArmazenamentoDeImagem(ok, 'fotos').remover([CAMINHO, 'b.png'])).toEqual({ _tag: 'Removido' });
    const comando = vi.mocked(ok.send).mock.calls[0][0] as DeleteObjectsCommand;
    expect(comando.input.Delete?.Objects).toEqual([{ Key: CAMINHO }, { Key: 'b.png' }]);

    const parcial = dubleDeCliente({ send: vi.fn(async () => ({ Errors: [{ Key: CAMINHO }] })) });
    expect((await new R2ArmazenamentoDeImagem(parcial, 'fotos').remover([CAMINHO]))._tag).toBe('Falhou');
    expect(await new R2ArmazenamentoDeImagem(ok, 'fotos').remover([])).toEqual({ _tag: 'Removido' });
  });

  it('assina leituras com GET pré-assinado na validade pedida', async () => {
    const cliente = dubleDeCliente();
    const r = await new R2ArmazenamentoDeImagem(cliente, 'fotos').assinarLeituras(['a.png', 'b.png'], 900);
    expect(r._tag).toBe('Assinadas');
    if (r._tag === 'Assinadas') expect(r.urls.get('b.png')).toBe('https://r2.test/b.png?assinado');
    expect(vi.mocked(cliente.assinar).mock.calls.every(([c, v]) => c instanceof GetObjectCommand && v === 900)).toBe(true);
  });
});
