import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabaseServer', () => ({ supabaseServer: {} }));

import { SupabaseArmazenamentoDeImagem } from './armazenamentoDeImagem';
import { escolherArmazenamentoDeImagem } from './armazenamentoDeImagemEscolhido';
import { R2ArmazenamentoDeImagem } from './armazenamentoDeImagemR2';

const R2_COMPLETO = {
  MEDIA_PROVIDER: 'r2',
  R2_ENDPOINT: 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com',
  R2_BUCKET: 'orbita-media-staging',
  R2_ACCESS_KEY_ID: 'chave-de-teste',
  R2_SECRET_ACCESS_KEY: 'segredo-de-teste',
};

describe('escolherArmazenamentoDeImagem', () => {
  it('usa o Supabase sem MEDIA_PROVIDER ou com supabase', () => {
    expect(escolherArmazenamentoDeImagem({})).toBeInstanceOf(SupabaseArmazenamentoDeImagem);
    expect(escolherArmazenamentoDeImagem({ MEDIA_PROVIDER: 'supabase' })).toBeInstanceOf(SupabaseArmazenamentoDeImagem);
  });

  it('usa o R2 com a configuração completa', () => {
    expect(escolherArmazenamentoDeImagem(R2_COMPLETO)).toBeInstanceOf(R2ArmazenamentoDeImagem);
  });

  it('falha alto com R2 incompleto, citando só os nomes dos campos', () => {
    const semSegredo = { ...R2_COMPLETO, R2_SECRET_ACCESS_KEY: undefined, R2_ACCESS_KEY_ID: 'nao-pode-vazar' };
    expect(() => escolherArmazenamentoDeImagem(semSegredo)).toThrow(/R2_SECRET_ACCESS_KEY/u);
    expect(() => escolherArmazenamentoDeImagem(semSegredo)).not.toThrow(/nao-pode-vazar/u);
  });

  it('recusa endpoint que não é do R2', () => {
    expect(() => escolherArmazenamentoDeImagem({ ...R2_COMPLETO, R2_ENDPOINT: 'https://exemplo.test' })).toThrow(/R2_ENDPOINT/u);
  });

  it('recusa provedor desconhecido', () => {
    expect(() => escolherArmazenamentoDeImagem({ MEDIA_PROVIDER: 's3' })).toThrow(/MEDIA_PROVIDER/u);
  });
});
