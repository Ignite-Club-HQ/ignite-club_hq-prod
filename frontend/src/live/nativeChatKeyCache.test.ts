import { webcrypto } from 'node:crypto';
import { type DelegationIdentity, Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import { Principal } from '@icp-sdk/core/principal';
import { bls12_381 } from '@noble/curves/bls12-381.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import dev from '../../../deploy/opencloud/dev.json';
import prod from '../../../deploy/opencloud/prod.json';
import type { FeatureBackendContext } from './featureRouter';
import type { DmKeyService } from './privateChat/vetkeysDmRetrieval';

const mock = vi.hoisted(() => ({
  platform: 'ios',
  identity: undefined as DelegationIdentity | undefined,
  values: new Map<string, unknown>(),
  get: vi.fn(), set: vi.fn(), remove: vi.fn(), messaging: vi.fn(), pii: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => mock.platform !== 'web', getPlatform: () => mock.platform },
}));
vi.mock('./internetIdentityAuth', () => ({ getCurrentInternetIdentity: async () => mock.identity }));
vi.mock('./domains', () => ({ connectLiveMessagingDomain: mock.messaging, connectLivePiiAccessControl: mock.pii }));
vi.mock('@aparajita/capacitor-secure-storage', () => ({
  KeychainAccess: { whenPasscodeSetThisDeviceOnly: 4 },
  SecureStorage: { get: mock.get, set: mock.set, remove: mock.remove },
}));

const encoder = new TextEncoder();
const account = Ed25519KeyIdentity.generate(new Uint8Array(32).fill(67));
const scopeId = 'fixture-team';
const scalar = 42n;
const publicBytes = bls12_381.G2.Point.BASE.multiply(scalar).toBytes();
const epoch = vi.fn();

async function fixture(inventory: typeof dev | typeof prod = dev, appAccount = account, group = 0) {
  const { DelegationChain, DelegationIdentity, Ed25519KeyIdentity } = await import('@icp-sdk/core/identity');
  const signer = Ed25519KeyIdentity.generate();
  const chain = await DelegationChain.create(appAccount, signer.getPublicKey(), new Date(Date.now() + 120_000));
  mock.identity = DelegationIdentity.fromDelegation(signer, chain);
  vi.stubEnv('IGNITE_LIVE_OPENCLOUD_ENV', inventory.environment);
  const target = {
    provider: 'icp', alias: inventory.environment, networkKind: 'cloud_engine', deploymentClass: 'cloud_engine',
    status: 'active', host: inventory.apiHost, canisterIds: { ...inventory.shared, ...inventory.groups[group].canisterIds },
  } as const;
  return { identity: mock.identity, target } satisfies FeatureBackendContext;
}

async function installRelay(ctx: FeatureBackendContext, kind: 'thread' | 'dm') {
  const { DerivedPublicKey, VetKey } = await import('@icp-sdk/vetkeys');
  const authority = Principal.fromText(ctx.target.canisterIds.messaging_domain);
  const relay = Principal.fromText(ctx.target.canisterIds.pii_access_control);
  const input = encoder.encode([authority.toText(), scopeId, ...(kind === 'thread' ? ['1'] : [])].join('\u001f'));
  const hash = bls12_381.G1.hashToCurve(new Uint8Array([...publicBytes, ...input]),
    { DST: 'BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_AUG_' }).multiply(scalar);
  const signature = bls12_381.G1.Point.fromAffine(hash.toAffine());
  const verified = VetKey.deserialize(signature.toBytes());
  const paid = vi.fn(async (_authority: Principal, _id: string, ...args: [Uint8Array] | [bigint, Uint8Array]) => {
    // Deterministic test replica for the SDK transport. All verification and
    // decryption on the app side use the unmodified vetKeys SDK.
    const nonce = 17n;
    const transport = bls12_381.G1.Point.fromBytes(args.length === 1 ? args[0] : args[1]);
    return { Ok: Uint8Array.of(
      ...bls12_381.G1.Point.BASE.multiply(nonce).toBytes(),
      ...bls12_381.G2.Point.BASE.multiply(nonce).toBytes(),
      ...signature.add(transport.multiply(nonce)).toBytes(),
    ) };
  });
  const copy = vi.fn().mockRejectedValue(new Error('Unexpected portable account key read'));
  mock.messaging.mockResolvedValue({ canisterId: authority, actor: { read_thread_encryption_epoch: epoch } });
  mock.pii.mockResolvedValue({ canisterId: relay, actor: {
    get_thread_vetkey_public_key: () => ({ Ok: publicBytes }), get_thread_vetkey: paid, read_thread_key_copy: copy,
  } });
  return { authority, input, verified, publicKey: DerivedPublicKey.deserialize(publicBytes), paid, copy };
}

function pendingRows(environment: string) {
  return JSON.parse(localStorage.getItem(`ignite.${environment}.device-chat-keys.v1.wraps`) ?? '{}').rows?.length;
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubEnv('IGNITE_LIVE_DEV_THREAD_VETKEYS', '1');
  vi.stubEnv('IGNITE_LIVE_DEV_CHAT_KEY_REUSE', '1');
  vi.stubEnv('IGNITE_LIVE_PROD_CHAT_KEY_REUSE', undefined);
  mock.platform = 'ios';
  localStorage.clear();
  mock.values.clear();
  mock.get.mockReset().mockImplementation(async name => mock.values.get(name) ?? null);
  mock.set.mockReset().mockImplementation(async (name, value) => { mock.values.set(name, value); });
  mock.remove.mockReset().mockImplementation(async name => { mock.values.delete(name); });
  epoch.mockReset().mockResolvedValue({ Ok: 1n });
});
afterEach(async () => {
  await (await import('./nativeChatKeyVault')).clearNativeChatKeyCache();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const nativePlatforms = ['ios', 'android'];
const prodCases = nativePlatforms.flatMap(platform => prod.groups.map((group, index) => ({
  name: `${platform} PROD ${group.id}`, platform, inventory: prod, group: index,
})));

it.each([
  ...nativePlatforms.map(platform => ({ name: `${platform} DEV`, platform, inventory: dev, group: 0 })),
  ...prodCases,
])('recovers a shared chat on $name with one derivation in four cold opens', async ({ platform, inventory, group }) => {
  mock.platform = platform;
  if (inventory === prod) {
    vi.stubEnv('IGNITE_LIVE_PROD_THREAD_VETKEYS', '1');
    vi.stubEnv('IGNITE_LIVE_PROD_CHAT_KEY_REUSE', '1');
  }
  const reader = await fixture(inventory, account, group);
  const { authority, paid, copy } = await installRelay(reader, 'thread');
  let thread = await import('./threadEncryption');
  const binding = { conversation: scopeId, author: reader.identity.getPrincipal(), key: 'fixture-message' };
  const body = await thread.encryptThreadText(reader, authority, binding, 'Fixture thread history');
  expect(await thread.decryptThreadText(reader, authority, binding, body)).toBe('Fixture thread history');
  await vi.waitFor(() => expect(pendingRows(inventory.environment)).toBe(1));
  expect(mock.set).toHaveBeenCalledWith(expect.any(String), expect.any(Object), false, false, 4);
  expect(localStorage.getItem(`ignite.${inventory.environment}.device-chat-keys.v1.wraps`)).not.toContain(scopeId);
  for (let restart = 0; restart < 3; restart++) {
    vi.resetModules();
    thread = await import('./threadEncryption');
    const fresh = await fixture(inventory, account, group);
    epoch.mockResolvedValue({ Ok: 2n });
    expect(await thread.decryptThreadText(fresh, authority, binding, body, true)).toBe('');
    expect(await thread.decryptThreadText(fresh, authority, binding, body)).toBe('Fixture thread history');
  }
  expect(epoch).toHaveBeenCalledTimes(4);
  expect(paid).toHaveBeenCalledOnce();
  expect(copy).not.toHaveBeenCalled();
  vi.resetModules();
  thread = await import('./threadEncryption');
  epoch.mockResolvedValue({ Err: 'Current membership required' });
  await expect(thread.decryptThreadText(await fixture(inventory, account, group), authority, binding, body))
    .rejects.toThrow('Current membership required');
  expect(paid).toHaveBeenCalledOnce();
});

it.each(prodCases)('reuses a DM key on $name and denies a blocked DM without another derivation', async ({ platform, group }) => {
  mock.platform = platform;
  vi.stubEnv('IGNITE_LIVE_PROD_CHAT_KEY_REUSE', '1');
  const initial = await fixture(prod, account, group);
  const { authority, publicKey, paid } = await installRelay(initial, 'dm');
  const authorize = vi.fn().mockResolvedValue(undefined);
  let { nativeChatKeyCache } = await import('./nativeChatKeyCache');
  let { VetKeysDmSession } = await import('./privateChat/vetkeysDmSession');
  const service: DmKeyService = {
    get_dm_vetkey: paid, get_dm_vetkey_public_key: async () => ({ Ok: publicKey.publicKeyBytes() }),
  };
  const sender = initial.identity.getPrincipal().toText();
  let session = new VetKeysDmSession(authority, sender, service, { cache: nativeChatKeyCache(initial)!, authorize });
  const ciphertext = await session.encrypt(scopeId, 'message', encoder.encode('Legacy encrypted DM'));
  await vi.waitFor(() => expect(pendingRows(prod.environment)).toBe(1));
  vi.resetModules();
  ({ nativeChatKeyCache } = await import('./nativeChatKeyCache'));
  ({ VetKeysDmSession } = await import('./privateChat/vetkeysDmSession'));
  const deviceCache = nativeChatKeyCache(await fixture(prod, account, group))!;
  session = new VetKeysDmSession(authority, sender, service, { cache: deviceCache, authorize });
  expect(await session.decryptCached(scopeId, 'message', sender, ciphertext)).toBeUndefined();
  expect(authorize).not.toHaveBeenCalled();
  const decrypted = await session.decrypt(scopeId, 'message', sender, ciphertext);
  expect(new TextDecoder().decode(decrypted)).toBe('Legacy encrypted DM');
  expect(authorize).toHaveBeenCalledExactlyOnceWith(scopeId);
  session.invalidate(scopeId);
  authorize.mockRejectedValue(new Error('DM access denied'));
  await expect(session.decrypt(scopeId, 'message', sender, ciphertext)).rejects.toThrow('DM access denied');
  expect(paid).toHaveBeenCalledOnce();
});

it('isolates saved keys by purpose, group, account, deployment and explicit sign-out', async () => {
  const reader = await fixture();
  const { input, verified, publicKey } = await installRelay(reader, 'thread');
  const { nativeChatKeyCache } = await import('./nativeChatKeyCache');
  const key = async () => publicKey;
  const authorize = vi.fn().mockResolvedValue(undefined);
  const cache = nativeChatKeyCache(reader)!;
  await cache.save('thread', input, verified);
  await expect(cache.restore('dm', input, key, authorize)).resolves.toBeUndefined();
  const otherGroup = { ...reader, target: { ...reader.target, canisterIds: { ...reader.target.canisterIds, ...dev.groups[1].canisterIds } } };
  await expect(nativeChatKeyCache(otherGroup)!.restore('thread', input, key, authorize)).resolves.toBeUndefined();
  mock.platform = 'web';
  expect(nativeChatKeyCache(reader)).toBeUndefined();
  mock.platform = 'ios';
  await expect(nativeChatKeyCache(await fixture(dev, Ed25519KeyIdentity.generate()))!.restore('thread', input, key, authorize)).resolves.toBeUndefined();
  expect(nativeChatKeyCache(await fixture(prod))).toBeUndefined();
  const relogin = await fixture();
  mock.remove.mockRejectedValue(new Error('OS vault unavailable'));
  const { retirePrivateProfileSession } = await import('./privateProfileSession');
  retirePrivateProfileSession();
  expect(pendingRows(dev.environment)).toBeUndefined();
  await expect(nativeChatKeyCache(relogin)!.restore('thread', input, key, authorize)).resolves.toBeUndefined();
  expect(authorize).not.toHaveBeenCalled();
});
