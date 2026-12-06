import { describe, expect, it, vi } from 'vitest';
import { createDevFcmTransport } from '../../../supabase/functions/icp-dev-push-sender/fcm';

const config = { supabaseUrl: 'https://ecsdwrarzfexssxtrymj.supabase.co', lovableKey: 'synthetic', connectionKey: 'synthetic' };
const device = { user: 'recipient', platform: 'android', token: 'test-device', active: true };
const preview = {
  notification: { title: 'New message', body: 'Open Ignite to read it.' },
  data: { ignite_backend: 'icp-dev', recipient: 'recipient', notification_id: 'chat-message-recipient',
    kind: 'message_chat', url: '/messages?conversation=team-1', preview_scope: 'team-1',
    preview_binding: 'send-1', preview_cipher: 'A'.repeat(160) },
};

function transport() {
  const fetcher = vi.fn(async (_url: string, _options?: RequestInit) =>
    new Response(JSON.stringify({ name: 'projects/test/messages/test' })));
  const send = createDevFcmTransport(config, fetcher);
  return { send, message: () => JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).message };
}

describe('private ICP background push transport', () => {
  it('passes only ciphertext to the Android background service', async () => {
    const { send, message } = transport();
    await send(device, preview);
    expect(message().notification).toBeUndefined();
    expect(message().data).toMatchObject({ preview_cipher: preview.data.preview_cipher, preview_environment: 'dev' });
  });

  it('keeps a generic iOS alert and lets the notification service decrypt it', async () => {
    const { send, message } = transport();
    await send({ ...device, platform: 'ios' }, preview);
    expect(message().notification).toEqual(preview.notification);
    expect(message().apns.payload.aps['mutable-content']).toBe(1);
  });

  it('preserves the ordinary notification format for non-message alerts', async () => {
    const { send, message } = transport();
    await send(device, { ...preview, data: { ...preview.data, kind: 'pitch_board_substitution' } });
    expect(message().notification).toEqual(preview.notification);
    expect(message().data.preview_cipher).toBeUndefined();
  });
});
