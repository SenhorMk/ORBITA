import { describe, expect, it } from 'vitest';

import fixtures from './__fixtures__/chatwoot-v4.19.1-webhooks.json';
import { ChatwootWebhookEventSchema } from './chatwootPort';

/**
 * MSG-016: o contrato do webhook passa a guardar os anexos, só com o que a
 * quarentena precisa. O formato do anexo segue o `push_event_data` do
 * Chatwoot 4.19.1; a prova contra a instância real está em
 * `chatwootReal.integracao.test.ts` (`npm run test:chatwoot`).
 */
const anexoReal = {
  id: 41, message_id: 10, file_type: 'image', account_id: 3, extension: null,
  data_url: 'http://127.0.0.1:3000/rails/active_storage/blobs/redirect/eyJfcmFpbHMiOnsiZGF0YSI6MSwicHVyIjoiYmxvYl9pZCJ9fQ==--abc/foto.jpg',
  thumb_url: 'http://127.0.0.1:3000/rails/active_storage/representations/redirect/xyz/foto.jpg',
  file_size: 2048, width: 640, height: 480,
};

const comAnexos = (attachments: unknown) => ({ ...fixtures.entrada_do_cliente_api_publica, content: null, attachments });

describe('anexos no contrato do webhook', () => {
  it('guarda id, tipo, URL e tamanho; miniatura e dimensões declaradas ficam fora', () => {
    const lido = ChatwootWebhookEventSchema.parse(comAnexos([anexoReal]));
    expect(lido.attachments).toEqual([{ id: 41, file_type: 'image', data_url: anexoReal.data_url, file_size: 2048 }]);
    expect(lido).not.toHaveProperty('content');
  });

  it('anexo malformado é descartado sem recusar a entrega; a lista é cortada em 20', () => {
    const lido = ChatwootWebhookEventSchema.parse(comAnexos([{ sem: 'id' }, 'texto', anexoReal, ...Array.from({ length: 30 }, (_, i) => ({ ...anexoReal, id: 100 + i }))]));
    expect(lido.attachments).toHaveLength(18);
    expect(lido.attachments?.[0].id).toBe(41);
  });

  it('reler o payload já gravado não muda nada (a inbox grava o normalizado)', () => {
    const uma = ChatwootWebhookEventSchema.parse(comAnexos([anexoReal]));
    expect(ChatwootWebhookEventSchema.parse(uma)).toEqual(uma);
  });

  it('evento sem anexos continua igual', () => {
    expect(ChatwootWebhookEventSchema.parse(fixtures.entrada_do_cliente_api_publica)).not.toHaveProperty('attachments');
  });
});
