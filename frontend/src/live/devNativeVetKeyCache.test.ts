import { webcrypto } from 'node:crypto';
import type { Identity } from '@icp-sdk/core/agent';
import { DelegationChain, DelegationIdentity, Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import type { VetKey } from '@icp-sdk/vetkeys';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearDevNativeVetKeyCache, devNativeVetKeySlot } from './devNativeVetKeyCache';
import { retirePrivateProfileSession } from './privateProfileSession';

const state = vi.hoisted(() => ({
  platform: 'ios',
  environment: 'opencloud-dev',
  identity: null as Identity | null,
  value: null as unknown,
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => state.platform !== 'web', getPlatform: () => state.platform },
}));
vi.mock('./opencloudEnvironment', () => ({ opencloudEnvironment: () => state.environment }));
vi.mock('./internetIdentityAuth', () => ({ getCurrentInternetIdentity: async () => state.identity }));
vi.mock('@aparajita/capacitor-secure-storage', () => ({
  KeychainAccess: { whenPasscodeSetThisDeviceOnly: 4 },
  SecureStorage: { get: state.get, set: state.set, remove: state.remove },
}));

const target = { host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net', canisterIds: { identity_access: 'h5lly-yyaaa-aaac5-aadqq-cai' } };
const relay = 'ekzhk-jaaaa-aaac5-aadya-cai';
const dm = { kind: 'dm-sign-in' as const };
const names = { kind: 'club-name' as const, authority: 'him2v-zqaaa-aaac5-aadta-cai', club: 'test-club' };
const syntheticKey = { serialize: () => new Uint8Array(48).fill(23) } as VetKey;
const root = Ed25519KeyIdentity.generate(new Uint8Array(32).fill(1));

async function login(expires = new Date(Date.now() + 120_000)) {
  const signer = Ed25519KeyIdentity.generate();
  const chain = await DelegationChain.create(root, signer.getPublicKey(), expires);
  const identity = DelegationIdentity.fromDelegation(signer, chain);
  state.identity = identity;
  return { identity, signer, chain };
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  state.platform = 'ios';
  state.environment = 'opencloud-dev';
  state.identity = null;
  state.value = null;
  state.get.mockReset().mockImplementation(async () => state.value);
  state.set.mockReset().mockImplementation(async (_key, value) => { state.value = value; });
  state.remove.mockReset().mockImplementation(async () => { state.value = null; });
});
afterEach(async () => {
  state.platform = 'ios';
  state.environment = 'opencloud-dev';
  await clearDevNativeVetKeyCache();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('DEV native vetKey cache', () => {
  it('restores separate chat and club-name keys for the same restored delegation', async () => {
    const { identity, signer, chain } = await login();
    await devNativeVetKeySlot(identity, target, relay, dm)!.save(syntheticKey);
    expect(state.set).toHaveBeenCalledWith(expect.any(String), expect.any(Object), false, false, 4);
    await expect(devNativeVetKeySlot(identity, target, relay, names)!.read()).resolves.toBeUndefined();
    await devNativeVetKeySlot(identity, target, relay, names)!.save(syntheticKey);

    const restored = DelegationIdentity.fromDelegation(signer, DelegationChain.fromJSON(chain.toJSON()));
    state.identity = restored;
    for (const purpose of [dm, names]) {
      const key = await devNativeVetKeySlot(restored, target, relay, purpose)?.read();
      expect(Array.from(key ?? [])).toEqual(Array(48).fill(23));
    }
  });

  it('rejects a different login for the same principal and retires pending saves', async () => {
    const { identity } = await login();
    const slot = devNativeVetKeySlot(identity, target, relay, dm)!;
    await slot.save(syntheticKey);
    const next = await login();
    expect(next.identity.getPrincipal().toText()).toBe(identity.getPrincipal().toText());
    await expect(devNativeVetKeySlot(next.identity, target, relay, dm)!.read()).resolves.toBeUndefined();

    const pending = devNativeVetKeySlot(next.identity, target, relay, dm)!.save(syntheticKey);
    retirePrivateProfileSession();
    await pending;
    await clearDevNativeVetKeyCache();
    expect(state.value).toBeNull();
    expect(state.set).toHaveBeenCalledOnce();
  });

  it('fails safely for expired sessions, browser, PROD, and unknown authority', async () => {
    const { identity } = await login();
    const slot = devNativeVetKeySlot(identity, target, relay, dm)!;
    await slot.save(syntheticKey);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 120_001);
    await expect(slot.read()).resolves.toBeUndefined();
    vi.useRealTimers();

    for (const [platform, environment, canister] of [
      ['web', 'opencloud-dev', relay],
      ['ios', 'opencloud-prod', relay],
      ['ios', 'opencloud-dev', 'aaaaa-aa'],
      ['ios', 'opencloud-dev', 'fjvom-5yaaa-aaac5-aad6q-cai'],
    ]) {
      Object.assign(state, { platform, environment });
      expect(devNativeVetKeySlot(identity, target, canister, dm)).toBeUndefined();
    }
    expect(state.get).toHaveBeenCalledOnce();
  });
});
