import { createDecipheriv, createECDH, generateKeyPairSync, hkdfSync, randomBytes, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareNativeChatPreviews } from './nativeChatPreview';
import { createNativeQueueAuthority } from '../../../supabase/functions/icp-dev-push-sender/authority';
import { createNativeFcmTransport } from '../../../supabase/functions/icp-dev-push-sender/fcm';

beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());

function installation(recipient: string) {
  const receiver = createECDH('prime256v1');
  const publicKey = receiver.generateKeys();
  const auth = randomBytes(16);
  const target = { recipient, public_key: publicKey.toString('base64url'), auth_secret: auth.toString('base64url') };
  return {
    target,
    open(payload: string) {
      const record = Buffer.from(payload, 'base64url');
      const salt = record.subarray(0, 16);
      expect(record.readUInt32BE(16)).toBe(4096);
      expect(record[20]).toBe(65);
      const sender = record.subarray(21, 86);
      const ikm = Buffer.from(hkdfSync('sha256', receiver.computeSecret(sender), auth,
        Buffer.concat([Buffer.from('WebPush: info\0'), publicKey, sender]), 32));
      const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16));
      const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
      const decrypt = createDecipheriv('aes-128-gcm', key, nonce);
      decrypt.setAuthTag(record.subarray(-16));
      const bytes = Buffer.concat([decrypt.update(record.subarray(86, -16)), decrypt.final()]);
      expect(bytes.at(-1)).toBe(2);
      return JSON.parse(bytes.subarray(0, -1).toString('utf8'));
    },
  };
}

describe('sealed native chat previews', () => {
  it('opens as a standard authenticated record only on its intended device', async () => {
    const android = installation('recipient');
    const secondDevice = installation('recipient');
    const targets = [android.target, secondDevice.target];
    const [first, second] = await prepareNativeChatPreviews(async () => targets, 'dm-77', 'send-98', 'Hello @[Coach](private-id)');
    const claims = ['recipient', 'dm-77', 'send-98', 'Hello @Coach', expect.any(Number)];
    expect(android.open(first.payload)).toEqual(claims);
    expect(secondDevice.open(second.payload)).toEqual(claims);
    expect(() => secondDevice.open(first.payload)).toThrow();
    const altered = Buffer.from(first.payload, 'base64url');
    altered[altered.length - 1] ^= 1;
    expect(() => android.open(altered.toString('base64url'))).toThrow();
    expect(JSON.stringify([first, second])).not.toContain('Hello');
  });

  it('binds a scheduled substitution to the recipient, club, window and due-time expiry', async () => {
    const { target, open } = installation('runner');
    const key = 'pitch-sub-8e80ac03-552b-41cf-be73-c4970e5f19c3-2-0';
    const body = 'Player off: Alex · Player on: Sam';
    const expiry = Date.now() + 1_500_000;
    const [sealed] = await prepareNativeChatPreviews(async () => [target], 'club-1', key, body, undefined, expiry);
    expect(open(sealed.payload)).toEqual(['runner', 'club-1', key, body, expiry]);
    expect(JSON.stringify(sealed)).not.toContain('Alex');
  });

  it('seals a substitution when the scoped device lookup takes longer than the chat budget', async () => {
    vi.useFakeTimers();
    try {
      const { target, open } = installation('runner');
      const due = Date.now() + 60_000;
      const key = 'pitch-sub-8e80ac03-552b-41cf-be73-c4970e5f19c3-1-600';
      const preview = 'Player off: Alex · Player on: Sam';
      const result = prepareNativeChatPreviews(
        () => new Promise(resolve => setTimeout(() => resolve([target]), 5000)),
        'club-1', key, preview, undefined, due + 300_000, 15_000,
      );
      await vi.advanceTimersByTimeAsync(5000);
      const [sealed] = await result;
      expect(open(sealed.payload)).toEqual(['runner', 'club-1', key, preview, due + 300_000]);
    } finally { vi.useRealTimers(); }
  });

  it('carries the two names from the authorized queue through LIVE FCM to the intended Android installation', async () => {
    const { target, open } = installation('runner');
    const key = 'pitch-grp-1-pitch-sub-8e80ac03-552b-41cf-be73-c4970e5f19c3-2-0';
    const names = 'Player off: Alex · Player on: Sam';
    const expiry = Date.now() + 300_000;
    const [sealed] = await prepareNativeChatPreviews(async () => [target], 'club-1', key, names, undefined, expiry);
    const reserved = await createNativeQueueAuthority({
      reserve_native_push: async () => ({ Ok: [{
        receipt: 'receipt', user: target.recipient, token: 'test-device', platform: 'android',
        notification_id: `${key}-${target.recipient}`, kind: 'pitch_board_substitution',
        related_id: ['event-group-grp-1\u001fevt-1'], scope: 'club-1', key,
        body: ['A planned substitution is due'], private_preview: [{ binding: key, payload: sealed.payload }],
      }] }),
      settle_native_push: async () => ({ Ok: null }),
    }).reserveNext();
    expect(reserved).toBeDefined();

    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const mockFetch = vi.fn(async (_url: string, _options?: RequestInit) =>
      _url === 'https://oauth2.googleapis.com/token'
        ? Response.json({ access_token: 'fixture-token' })
        : Response.json({ name: 'projects/ignite-club-hq/messages/test' }));
    const send = createNativeFcmTransport({
      supabaseUrl: 'https://yabcfiuntwqjwvschnji.supabase.co',
      serviceAccountJson: JSON.stringify({
        project_id: 'ignite-club-hq', client_email: 'fixture@example.invalid',
        private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      }),
    }, mockFetch);
    expect(await send(reserved!.device, reserved!.payload)).toMatchObject({ ok: true });
    const [, [url, request]] = mockFetch.mock.calls;
    expect(url).toBe('https://fcm.googleapis.com/v1/projects/ignite-club-hq/messages:send');
    const { message } = JSON.parse(String(request?.body));
    expect(message.notification).toBeUndefined();
    expect(message.data).toMatchObject({ preview_environment: 'prod', preview_binding: key, url: '/events/evt-1/groups/grp-1/pitch?openPitchBoard=1' });
    expect(request?.body).not.toContain('Alex');
    expect(open(message.data.preview_cipher)).toEqual(['runner', 'club-1', key, names, expiry]);
  });

  it('returns no body when the directory is absent or the key is invalid', async () => {
    expect(await prepareNativeChatPreviews(async () => { throw new Error('Unavailable'); }, 'dm-1', 'send-1', 'Private')).toEqual([]);
    const target = { ...installation('recipient').target, public_key: 'A'.repeat(87) };
    expect(await prepareNativeChatPreviews(async () => [target], 'dm-1', 'send-1', 'Private')).toEqual([]);
  });
});
