import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserVaultBinding, forgetBrowserEncryptionVault, openBrowserEncryptionVault, openNativeEncryptionVault,
  saveBrowserEncryptionVault, saveNativeEncryptionVault } from './accountEncryptionDeviceVault';

const native = vi.hoisted(() => ({ enabled: false, save: vi.fn(), open: vi.fn(), remove: vi.fn() }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => native.enabled } }));
vi.mock('@capgo/capacitor-native-biometric', () => ({ AccessControl: { BIOMETRY_CURRENT_SET: 1 },
  NativeBiometric: { setCredentials: native.save, getSecureCredentials: native.open, deleteCredentials: native.remove } }));

const scope = { account: 'sample', identity: 'identity', relay: 'relay', principal: 'principal' };
const payload = { signerSeed: new Uint8Array(32).fill(22), serializedUnlock: new Uint8Array(48).fill(31), generation: 4n };

class PlatformCredential {
  readonly rawId = Uint8Array.of(5, 7, 11).buffer;
  readonly response: { authenticatorData: ArrayBuffer; getAuthenticatorData: () => ArrayBuffer };
  constructor(flags = 4, private readonly withPrf = true) {
    const data = new Uint8Array(37);
    data[32] = flags;
    this.response = { authenticatorData: data.buffer, getAuthenticatorData: () => data.buffer };
  }
  getClientExtensionResults() {
    return this.withPrf ? { prf: { enabled: true, results: { first: new Uint8Array(32).fill(9).buffer } } } : {};
  }
}

const credentials = { create: vi.fn(), get: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks();
  native.enabled = false;
  localStorage.clear();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PublicKeyCredential', PlatformCredential);
  vi.stubGlobal('navigator', { credentials });
  credentials.create.mockResolvedValue(new PlatformCredential());
  credentials.get.mockResolvedValue(new PlatformCredential());
});
afterEach(() => vi.unstubAllGlobals());

describe('trusted encryption vault', () => {
  it('stores only authenticated ciphertext and denies transplant to a second account', async () => {
    const binding = await createBrowserVaultBinding();
    await saveBrowserEncryptionVault(scope, binding, payload);
    expect(localStorage.length).toBe(1);
    const [slot] = Object.keys(localStorage);
    const ciphertext = localStorage.getItem(slot)!;
    expect(Object.keys(JSON.parse(ciphertext)).sort()).toEqual(['ciphertext', 'credential', 'nonce', 'salt']);
    expect(ciphertext).not.toContain(btoa(String.fromCharCode(...payload.signerSeed)));
    expect(ciphertext).not.toContain(btoa(String.fromCharCode(...payload.serializedUnlock)));
    await expect(openBrowserEncryptionVault(scope)).resolves.toEqual(payload);
    localStorage.setItem(slot.replace('sample', 'another'), ciphertext);
    await expect(openBrowserEncryptionVault({ ...scope, account: 'another' })).rejects.toThrow();
    forgetBrowserEncryptionVault(scope);
    await expect(openBrowserEncryptionVault(scope)).rejects.toThrow('unavailable');
  });

  it('refuses non-verified, synced and PRF-unavailable credentials', async () => {
    credentials.create.mockResolvedValueOnce(new PlatformCredential(0x0c));
    await expect(createBrowserVaultBinding()).rejects.toThrow('Device-bound');
    const binding = await createBrowserVaultBinding();
    credentials.get.mockResolvedValueOnce(new PlatformCredential(0x00));
    await expect(saveBrowserEncryptionVault(scope, binding, payload)).rejects.toThrow('Device-bound');
    credentials.get.mockResolvedValueOnce(new PlatformCredential(0x04, false));
    await expect(saveBrowserEncryptionVault(scope, binding, payload)).rejects.toThrow('PRF unavailable');
    expect(localStorage.length).toBe(0);
  });

  it('uses the biometric-bound native storage mode in a separate slot', async () => {
    native.enabled = true;
    native.save.mockResolvedValue(undefined);
    await saveNativeEncryptionVault(scope, payload);
    const [saved] = native.save.mock.calls[0];
    expect(saved).toMatchObject({ server: expect.stringContaining('ignite.opencloud-dev.encryption-vault'), accessControl: 1, authValidityDuration: 0 });
    native.open.mockResolvedValue(saved);
    await expect(openNativeEncryptionVault(scope)).resolves.toEqual(payload);
    await expect(openNativeEncryptionVault({ ...scope, account: 'another' })).rejects.toThrow('account changed');
    expect(localStorage.length).toBe(0);
  });
});
