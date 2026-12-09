import { describe, expect, it } from 'vitest';

import type { Produto } from '@/types';

import { estabilizarUrlsDeImagem, REUSO_DA_URL_ASSINADA_MS, type UrlsGuardadas } from './urlsDeImagemEstaveis';

function produto(campos: Partial<Produto>): Produto {
  return { id: 'p1', nome: 'Produto', ...campos } as Produto;
}

describe('URLs de foto estáveis entre releituras do painel', () => {
  it('reaproveita a URL assinada anterior enquanto o caminho não muda', () => {
    const guardadas: UrlsGuardadas = new Map();
    estabilizarUrlsDeImagem([produto({ imagem_storage_path: 'org/a.png', imagem_url: 'https://s/a?token=1' })], guardadas, 0);

    const [depois] = estabilizarUrlsDeImagem(
      [produto({ imagem_storage_path: 'org/a.png', imagem_url: 'https://s/a?token=2' })], guardadas, 30_000);

    expect(depois?.imagem_url).toBe('https://s/a?token=1');
  });

  it('foto trocada (caminho novo) aparece na hora', () => {
    const guardadas: UrlsGuardadas = new Map();
    estabilizarUrlsDeImagem([produto({ imagem_storage_path: 'org/a.png', imagem_url: 'https://s/a?token=1' })], guardadas, 0);

    const [depois] = estabilizarUrlsDeImagem(
      [produto({ imagem_storage_path: 'org/b.png', imagem_url: 'https://s/b?token=1' })], guardadas, 30_000);

    expect(depois?.imagem_url).toBe('https://s/b?token=1');
  });

  it('passada a janela de reuso, adota a assinatura nova antes de a antiga expirar', () => {
    const guardadas: UrlsGuardadas = new Map();
    estabilizarUrlsDeImagem([produto({ imagem_storage_path: 'org/a.png', imagem_url: 'https://s/a?token=1' })], guardadas, 0);

    const [depois] = estabilizarUrlsDeImagem(
      [produto({ imagem_storage_path: 'org/a.png', imagem_url: 'https://s/a?token=2' })], guardadas, REUSO_DA_URL_ASSINADA_MS);
    const [maisTarde] = estabilizarUrlsDeImagem(
      [produto({ imagem_storage_path: 'org/a.png', imagem_url: 'https://s/a?token=3' })], guardadas, REUSO_DA_URL_ASSINADA_MS + 30_000);

    expect(depois?.imagem_url).toBe('https://s/a?token=2');
    expect(maisTarde?.imagem_url).toBe('https://s/a?token=2');
  });

  it('não mexe na imagem do Bling, que não é assinada', () => {
    const guardadas: UrlsGuardadas = new Map();
    const bling = produto({ imagem_url: 'https://bling/x.png' });

    expect(estabilizarUrlsDeImagem([bling], guardadas, 0)[0]).toBe(bling);
    expect(guardadas.size).toBe(0);
  });
});
