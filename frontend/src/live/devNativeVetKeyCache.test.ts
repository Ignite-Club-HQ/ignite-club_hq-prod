import { webcrypto } from 'node:crypto';
import type { Identity } from '@icp-sdk/core/agent';
import { DelegationChain, DelegationIdentity, Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import type { VetKey } from '@icp-sdk/vetkeys';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearDevNativeVetKeyCache, devNativeVetKeySlot } from './devNativeVetKeyCache';
import { retirePrivateProfileSession } from './privateProfileSession';
import prod from '../../../deploy/opencloud/prod.json';

const state = vi.hoisted(() => ({
  platform: 'ios',
  environment: 'opencloud-dev',
  identity: null as Identity | null,
  values: new Map<string, unknown>(),
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => state.platform !== 'web', getPlatform: () => state.platform },
}));
vi.mock('./opencloudEnvironment', () => ({
  opencloudEnvironment: () => state.environment,
  prodVetKeyRecoveryEnabled: () => state.environment === 'opencloud-prod' && import.meta.env.IGNITE_LIVE_PROD_VETKEY_RECOVERY === '1',
}));
vi.mock('./internetIdentityAuth', () => ({ getCurrentInternetIdentity: async () => state.identity }));
vi.mock('@aparajita/capacitor-secure-storage', () => ({
  KeychainAccess: { whenPasscodeSetThisDeviceOnly: 4 },
  SecureStorage: { get: state.get, set: state.set, remove: state.remove },
}));

const relay = 'ekzhk-jaaaa-aaac5-aadya-cai';
const target = { host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net', canisterIds: {
  identity_access: 'h5lly-yyaaa-aaac5-aadqq-cai', pii_access_control: relay,
} };
const dm = { kind: 'dm-sign-in' as const };
const piiRecovery = { kind: 'pii-recovery' as const };
const names = { kind: 'club-name' as const, authority: 'him2v-zqaaa-aaac5-aadta-cai', club: 'test-club' };
const photos = { kind: 'club-photo' as const, club: names.club };
const ownName = { kind: 'own-display-name' as const };
const syntheticKey = { serialize: () => new Uint8Array(48).fill(23) } as VetKey;
const root = Ed25519KeyIdentity.generate(new Uint8Array(32).fill(1));

async function login(expires = new Date(Date.now() + 120_000), account = root) {
  const signer = Ed25519KeyIdentity.generate();
  const chain = await DelegationChain.create(account, signer.getPublicKey(), expires);
  const identity = DelegationIdentity.fromDelegation(signer, chain);
  state.identity = identity;
  return { identity, signer, chain };
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  state.platform = 'ios';
  state.environment = 'opencloud-dev';
  state.identity = null;
  localStorage.clear();
  state.values.clear();
  state.get.mockReset().mockImplementation(async (key: string) => state.values.get(key));
  state.set.mockReset().mockImplementation(async (key: string, value) => { state.values.set(key, value); });
  state.remove.mockReset().mockImplementation(async (key: string) => { state.values.delete(key); });
});
afterEach(async () => {
  state.platform = 'ios';
  await clearDevNativeVetKeyCache();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it('stores PROD roster keys in the native vault and rejects cross-group and DEV pins', async () => {
  state.environment = 'opencloud-prod';
  vi.stubEnv('IGNITE_LIVE_PROD_VETKEY_RECOVERY', '1');
  const { identity } = await login();
  const ids = { ...prod.shared, ...prod.groups[1].canisterIds };
  const pinned = { host: prod.apiHost, provider: 'icp', networkKind: 'cloud_engine', status: 'active', canisterIds: ids } as const;
  const child = { kind: 'legacy-child-name' as const, child: 'child-own-1-201' };
  await devNativeVetKeySlot(identity, pinned, ids.pii_access_control, child)!.save(syntheticKey);
  expect([...state.values.keys()]).toEqual(['ignite.opencloud-prod.device-child-name-vetkeys.v1']);
  const { identity: renewed } = await login();
  expect(await devNativeVetKeySlot(renewed, pinned, ids.pii_access_control, child)!.read()).toEqual(syntheticKey.serialize());
  const foreignClub = { ...pinned, canisterIds: { ...ids, club_domain: prod.groups[0].canisterIds.club_domain } };
  expect(devNativeVetKeySlot(renewed, foreignClub, ids.pii_access_control, child)).toBeUndefined();
  expect(devNativeVetKeySlot(renewed, target, relay, child)).toBeUndefined();
  expect(devNativeVetKeySlot(renewed, pinned, ids.pii_access_control, dm)).toBeUndefined();
  await clearDevNativeVetKeyCache();
  expect(await devNativeVetKeySlot(renewed, pinned, ids.pii_access_control, child)!.read()).toBeUndefined();
});

describe('DEV native vetKey cache', () => {
  it('keeps a legacy child key in its own device vault and clears it on sign-out', async () => {
    const { identity } = await login();
    const child = { kind: 'legacy-child-name' as const, child: 'child-own-1-201' };
    const bound = { ...target, canisterIds: { ...target.canisterIds, club_domain: names.authority } };
    expect(devNativeVetKeySlot(identity, target, relay, child)).toBeUndefined();
    expect(devNativeVetKeySlot(identity, bound, relay, { ...child, child: 'mvp:fixture' })).toBeUndefined();
    await devNativeVetKeySlot(identity, bound, relay, child)!.save(syntheticKey);
    const renewed = await login();
    expect(await devNativeVetKeySlot(renewed.identity, bound, relay, child)!.read()).toEqual(syntheticKey.serialize());
    expect(await devNativeVetKeySlot(renewed.identity, bound, relay, { ...child, child: 'child-own-2-201' })!.read()).toBeUndefined();
    expect(await devNativeVetKeySlot(renewed.identity, bound, relay, names)!.read()).toBeUndefined();
    await clearDevNativeVetKeyCache();
    expect(await devNativeVetKeySlot(renewed.identity, bound, relay, child)!.read()).toBeUndefined();
  });

  it.each(['ios', 'android'])('isolates the child-name key from adult club names on %s', async platform => {
    state.platform = platform;
    const { identity } = await login();
    const children = { kind: 'club-child-names' as const, club: names.club };
    const bound = { ...target, canisterIds: { ...target.canisterIds, club_domain: names.authority } };
    expect(devNativeVetKeySlot(identity, target, relay, children)).toBeUndefined();
    const slot = devNativeVetKeySlot(identity, bound, relay, children)!;
    await slot.save(syntheticKey);
    expect(await devNativeVetKeySlot(identity, bound, relay, names)!.read()).toBeUndefined();
    const renewed = await login();
    expect(await devNativeVetKeySlot(renewed.identity, bound, relay, children)!.read()).toEqual(syntheticKey.serialize());
  });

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

  it('requires a new active identity after renewal and retires pending saves', async () => {
    const { identity } = await login();
    const slot = devNativeVetKeySlot(identity, target, relay, dm)!;
    await slot.save(syntheticKey);
    const next = await login();
    expect(next.identity.getPrincipal().toText()).toBe(identity.getPrincipal().toText());
    await expect(slot.read()).resolves.toBeUndefined();
    await expect(devNativeVetKeySlot(next.identity, target, relay, dm)!.read()).resolves.toEqual(syntheticKey.serialize());

    const pending = devNativeVetKeySlot(next.identity, target, relay, dm)!.save(syntheticKey);
    retirePrivateProfileSession();
    await pending;
    await clearDevNativeVetKeyCache();
    expect(state.values.size).toBe(0);
    expect(state.set).toHaveBeenCalledOnce();
  });

  it.each(['ios', 'android'])('restores distinct wrapping and PII scopes across renewal on %s', async platform => {
    state.platform = platform;
    const { identity } = await login();
    await expect(devNativeVetKeySlot(identity, target, relay, piiRecovery)!.read()).resolves.toBeUndefined();
    for (const purpose of [dm, piiRecovery, names, photos, ownName]) {
      await devNativeVetKeySlot(identity, target, relay, purpose)!.save(syntheticKey);
    }
    const renewed = (await login()).identity;
    for (const purpose of [dm, piiRecovery, names, photos, ownName]) {
      await expect(devNativeVetKeySlot(renewed, target, relay, purpose)!.read()).resolves.toEqual(syntheticKey.serialize());
    }
    await expect(devNativeVetKeySlot(renewed, target, relay, { ...photos, club: 'other-club' })!.read()).resolves.toBeUndefined();
    expect(devNativeVetKeySlot(renewed, target, relay, { ...names, authority: 'ed2mw-7iaaa-aaac5-aadzq-cai' })).toBeUndefined();
    expect(devNativeVetKeySlot(renewed, target, 'fjvom-5yaaa-aaac5-aad6q-cai', photos)).toBeUndefined();
    const other = (await login(undefined, Ed25519KeyIdentity.generate())).identity;
    await expect(devNativeVetKeySlot(other, target, relay, photos)!.read()).resolves.toBeUndefined();
    await expect(devNativeVetKeySlot(other, target, relay, dm)!.read()).resolves.toBeUndefined();
    await expect(devNativeVetKeySlot(other, target, relay, piiRecovery)!.read()).resolves.toBeUndefined();
  });

  it('blocks reuse after explicit retirement even if native deletion fails', async () => {
    const { identity } = await login();
    await devNativeVetKeySlot(identity, target, relay, photos)!.save(syntheticKey);
    state.remove.mockRejectedValue(new Error('Storage unavailable'));
    retirePrivateProfileSession();
    expect(state.values.size).toBe(1);
    const relogin = (await login()).identity;
    const slot = devNativeVetKeySlot(relogin, target, relay, photos)!;
    await expect(slot.read()).resolves.toBeUndefined();
    await slot.save(syntheticKey);
    await expect(slot.read()).resolves.toEqual(syntheticKey.serialize());
  });

  it('reuses a stored recovery key after one transient vault failure', async () => {
    const { identity } = await login();
    const slot = devNativeVetKeySlot(identity, target, relay, piiRecovery)!;
    await slot.save(syntheticKey);
    state.get.mockClear().mockRejectedValueOnce(new Error('Vault temporarily unavailable'));

    await expect(slot.read()).resolves.toEqual(syntheticKey.serialize());
    expect(state.get).toHaveBeenCalledTimes(2);
    state.get.mockClear().mockResolvedValueOnce(undefined);
    await expect(slot.read()).resolves.toBeUndefined();
    expect(state.get).toHaveBeenCalledOnce();
  });

  it('lets the same recovery read finish past the ordinary vault budget', async () => {
    const { identity } = await login();
    const slot = devNativeVetKeySlot(identity, target, relay, dm)!;
    await slot.save(syntheticKey);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    state.get.mockClear();
    const started = new Promise<void>(resolve => {
      state.get.mockImplementationOnce((key: string) => new Promise(read => {
        setTimeout(() => read(state.values.get(key)), 2000);
        resolve();
      }));
    });
    const read = slot.read();
    await started;
    await vi.advanceTimersByTimeAsync(2100);

    await expect(read).resolves.toEqual(syntheticKey.serialize());
    expect(state.get).toHaveBeenCalledOnce();
  });

  it('expires a PII copy 30 days after derivation even with a valid new delegation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { identity } = await login();
    await devNativeVetKeySlot(identity, target, relay, names)!.save(syntheticKey);
    await devNativeVetKeySlot(identity, target, relay, piiRecovery)!.save(syntheticKey);
    vi.setSystemTime(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const renewed = (await login()).identity;
    await expect(devNativeVetKeySlot(renewed, target, relay, names)!.read()).resolves.toBeUndefined();
    await expect(devNativeVetKeySlot(renewed, target, relay, piiRecovery)!.read()).resolves.toEqual(syntheticKey.serialize());
    vi.setSystemTime(Date.now() + 150 * 24 * 60 * 60 * 1000);
    const expired = (await login()).identity;
    await expect(devNativeVetKeySlot(expired, target, relay, piiRecovery)!.read()).resolves.toBeUndefined();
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
