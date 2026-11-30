import { beforeAll, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';

const store = new Map<string, string>();
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock('@capgo/capacitor-native-biometric', () => ({ NativeBiometric: {
  setCredentials: async ({ server, password }: { server: string; password: string }) => { store.set(server, password); },
  getCredentials: async ({ server }: { server: string }) => { const password = store.get(server); if (!password) throw new Error('missing'); return { username: 'device-key', password }; },
} }));
beforeAll(() => vi.stubGlobal('crypto', webcrypto));

describe('phone device key custody', () => {
  it('keeps the key in the secure store and reopens the same nonextractable key', async () => {
    const { createDeviceKey, loadDeviceKey } = await import('./deviceKeyCustody');
    const key = await createDeviceKey('slot-a');
    expect(key.extractable).toBe(false);
    const iv = new Uint8Array(12);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode('hi'));
    const again = await loadDeviceKey('slot-a');
    expect(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, again, ct))).toBe('hi');
  });
  it('fails closed when the secure store has no key for this account', async () => {
    const { loadDeviceKey } = await import('./deviceKeyCustody');
    await expect(loadDeviceKey('other-slot')).rejects.toThrow();
  });
});
