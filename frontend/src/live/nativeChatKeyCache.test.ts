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

function encryptedFixtureKey(input: Uint8Array, transportBytes: Uint8Array) {
  const signature = bls12_381.G1.hashToCurve(new Uint8Array([...publicBytes, ...input]),
    { DST: 'BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_AUG_' }).multiply(scalar);
  const nonce = 17n;
  const transport = bls12_381.G1.Point.fromBytes(transportBytes);
  return Uint8Array.of(
    ...bls12_381.G1.Point.BASE.multiply(nonce).toBytes(),
    ...bls12_381.G2.Point.BASE.multiply(nonce).toBytes(),
    ...bls12_381.G1.Point.fromAffine(signature.toAffine()).add(transport.multiply(nonce)).toBytes(),
  );
}

type TestSession = { signer: string; delegation: string };
async function fixture(inventory: typeof dev | typeof prod = dev, appAccount = account, group = 0, restored?: TestSession) {
  const { DelegationChain, DelegationIdentity, Ed25519KeyIdentity } = await import('@icp-sdk/core/identity');
  const signer = restored ? Ed25519KeyIdentity.fromJSON(restored.signer) : Ed25519KeyIdentity.generate();
  const chain = restored ? DelegationChain.fromJSON(restored.delegation) :
    await DelegationChain.create(appAccount, signer.getPublicKey(), new Date(Date.now() + 120_000));
  mock.identity = DelegationIdentity.fromDelegation(signer, chain);
  vi.stubEnv('IGNITE_LIVE_OPENCLOUD_ENV', inventory.environment);
  const target = {
    provider: 'icp', alias: inventory.environment, networkKind: 'cloud_engine', deploymentClass: 'cloud_engine',
    status: 'active', host: inventory.apiHost, canisterIds: { ...inventory.shared, ...inventory.groups[group].canisterIds },
  } as const;
  const ctx: FeatureBackendContext = { identity: mock.identity, target };
  return { ...ctx, testSession: { signer: JSON.stringify(signer.toJSON()), delegation: JSON.stringify(chain.toJSON()) } };
}

async function installRelay(ctx: FeatureBackendContext, kind: 'thread' | 'dm', generation = 1n) {
  const { DerivedPublicKey, VetKey } = await import('@icp-sdk/vetkeys');
  const authority = Principal.fromText(ctx.target.canisterIds.messaging_domain);
  const relay = Principal.fromText(ctx.target.canisterIds.pii_access_control);
  const input = encoder.encode([authority.toText(), scopeId, ...(kind === 'thread' ? [generation.toString()] : [])].join('\u001f'));
  const hash = bls12_381.G1.hashToCurve(new Uint8Array([...publicBytes, ...input]),
    { DST: 'BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_AUG_' }).multiply(scalar);
  const signature = bls12_381.G1.Point.fromAffine(hash.toAffine());
  const verified = VetKey.deserialize(signature.toBytes());
  const paid = vi.fn(async (_authority: Principal, _id: string, ...args: [Uint8Array] | [bigint, Uint8Array]) => {
    return { Ok: encryptedFixtureKey(input, args.length === 1 ? args[0] : args[1]) };
  });
  const copy = vi.fn().mockRejectedValue(new Error('Unexpected portable account key read'));
  mock.messaging.mockResolvedValue({ canisterId: authority, actor: { read_thread_encryption_epoch: epoch } });
  const verification = vi.fn(() => ({ Ok: publicBytes }));
  mock.pii.mockResolvedValue({ canisterId: relay, actor: {
    get_thread_vetkey_public_key: verification, get_thread_vetkey: paid, read_thread_key_copy: copy,
  } });
  return { authority, input, verified, publicKey: DerivedPublicKey.deserialize(publicBytes), paid, copy, verification };
}

function pendingRows(environment: string) {
  return JSON.parse(localStorage.getItem(`ignite.${environment}.device-chat-keys.v1.wraps`) ?? '{}').rows?.length;
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubEnv('IGNITE_LIVE_DEV_THREAD_VETKEYS', '1');
  vi.stubEnv('IGNITE_LIVE_DEV_CHAT_KEY_REUSE', '1');
  vi.stubEnv('IGNITE_LIVE_PROD_CHAT_KEY_REUSE', undefined);
  vi.stubEnv('IGNITE_LIVE_PROD_VETKEY_RECOVERY', undefined);
  vi.stubEnv('IGNITE_LIVE_DEV_NATIVE_THREAD_RECOVERY', '0');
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
  const { authority, paid, copy, verification } = await installRelay(reader, 'thread');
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
    expect(await thread.decryptThreadText(fresh, authority, binding, body, 'memory-preview')).toBe('');
    expect(await thread.decryptThreadText(fresh, authority, binding, body)).toBe('Fixture thread history');
  }
  expect(epoch).toHaveBeenCalledTimes(4);
  expect(verification).toHaveBeenCalledOnce();
  expect(paid).toHaveBeenCalledOnce();
  expect(copy).not.toHaveBeenCalled();
  vi.resetModules();
  thread = await import('./threadEncryption');
  epoch.mockResolvedValue({ Err: 'Current membership required' });
  await expect(thread.decryptThreadText(await fixture(inventory, account, group), authority, binding, body))
    .rejects.toThrow('Current membership required');
  expect(paid).toHaveBeenCalledOnce();
});

it.each(['ios', 'android'])('counts cold, returning, expired and rotated shared-chat unlocks on %s', async platform => {
  mock.platform = platform;
  vi.stubEnv('IGNITE_LIVE_DEV_NATIVE_THREAD_RECOVERY', '1');
  vi.stubEnv('IGNITE_LIVE_PROD_THREAD_VETKEYS', '1');
  vi.stubEnv('IGNITE_LIVE_PROD_CHAT_KEY_REUSE', '1');
  const initial = await fixture(prod);
  const { authority, paid, copy } = await installRelay(initial, 'thread');
  const binding = { conversation: scopeId, author: initial.identity.getPrincipal(), key: 'fixture-message' };
  let thread = await import('./threadEncryption');
  const body = await thread.encryptThreadText(initial, authority, binding, 'Fixture thread history');
  expect(paid).not.toHaveBeenCalled();

  const row = {
    conversation_id: scopeId, sender: binding.author, idempotency_key: binding.key, reply_to_id: [],
    body, sequence: 1n,
  };
  mock.messaging.mockResolvedValue({ canisterId: authority, actor: {
    read_thread_encryption_epoch: epoch,
    read_account_open_conversation: async () => ({ Ok: { page: { messages: [row], latest_sequence: [1n] } } }),
  } });
  const { readLiveInboxMessagePreview } = await import('./features/messaging');
  const preview = await readLiveInboxMessagePreview(initial, scopeId);
  expect(preview?.message.body).toBe('');
  expect(paid).not.toHaveBeenCalled();
  expect(preview?.unlock).toBeTypeOf('function');
  await preview?.unlock?.();
  const { readThreadPreview } = await import('./threadPreviewMemory');
  expect(readThreadPreview(preview?.encrypted_thread_preview)).toBe('Fixture thread history');
  expect(paid).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(pendingRows(prod.environment)).toBe(1));
  expect(await thread.decryptThreadText(initial, authority, binding, body)).toBe('Fixture thread history');
  expect(paid).toHaveBeenCalledOnce();

  vi.resetModules();
  thread = await import('./threadEncryption');
  const restarted = await fixture(prod, account, 0, initial.testSession);
  expect(await thread.decryptThreadText(restarted, authority, binding, body)).toBe('Fixture thread history');
  expect(paid).toHaveBeenCalledOnce();
  vi.resetModules();
  thread = await import('./threadEncryption');
  const renewed = await fixture(prod);
  expect(await thread.decryptThreadText(renewed, authority, binding, body)).toBe('Fixture thread history');
  expect(paid).toHaveBeenCalledOnce();

  const afterExpiry = Date.now() + 31 * 24 * 60 * 60 * 1000;
  vi.spyOn(Date, 'now').mockReturnValue(afterExpiry);
  vi.resetModules();
  thread = await import('./threadEncryption');
  const expired = await fixture(prod);
  expect(await thread.decryptThreadText(expired, authority, binding, body)).toBe('Fixture thread history');
  expect(paid).toHaveBeenCalledTimes(2);

  const rotated = await installRelay(expired, 'thread', 2n);
  epoch.mockResolvedValue({ Ok: 2n });
  const newBinding = { ...binding, key: 'new-generation' };
  const newBody = await thread.encryptThreadText(expired, authority, newBinding, 'New generation', 2n);
  expect(rotated.paid).not.toHaveBeenCalled();
  expect(await thread.decryptThreadText(expired, authority, newBinding, newBody)).toBe('New generation');
  expect(rotated.paid).toHaveBeenCalledExactlyOnceWith(authority, scopeId, 2n, expect.any(Uint8Array));
  expect(copy).not.toHaveBeenCalled();
});

it.each([['ios', dev], ['android', dev], ['ios', prod], ['android', prod]] as const)(
  'uses only a verified stored thread key for inbox previews on %s', async (platform, inventory) => {
  mock.platform = platform;
  if (inventory === prod) {
    vi.stubEnv('IGNITE_LIVE_PROD_VETKEY_RECOVERY', '1');
    vi.stubEnv('IGNITE_LIVE_PROD_THREAD_VETKEYS', '1');
    vi.stubEnv('IGNITE_LIVE_PROD_CHAT_KEY_REUSE', '1');
  }
  const ctx = await fixture(inventory);
  const { authority, paid, copy } = await installRelay(ctx, 'thread');
  const binding = { conversation: scopeId, author: ctx.identity.getPrincipal(), key: 'message' };
  const thread = await import('./threadEncryption');
  const body = await thread.encryptThreadText(ctx, authority, binding, 'Fixture message');
  const row = { conversation_id: scopeId, sender: binding.author, idempotency_key: binding.key,
    reply_to_id: [] as [], body, sequence: 1n };
  mock.messaging.mockResolvedValue({ canisterId: authority, actor: {
    read_thread_encryption_epoch: epoch,
    read_account_open_conversation: async () => ({ Ok: { page: { messages: [row], latest_sequence: [1n] } } }),
  } });

  const cold = await (await import('./features/messaging')).readLiveInboxMessagePreview(ctx, scopeId);
  await cold?.unlock?.();
  expect(paid).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
  expect(cold?.encrypted_thread_preview?.cacheOnly).toBe(true);
  expect((await import('./threadPreviewMemory')).readThreadPreview(cold?.encrypted_thread_preview)).toBeUndefined();

  // Opening the actual conversation still unlocks history on demand.
  await expect(thread.decryptThreadRecord(ctx, authority, row)).resolves.toMatchObject({ body: 'Fixture message' });
  expect(paid).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(pendingRows(inventory.environment)).toBe(1));
  copy.mockClear();

  vi.resetModules();
  const restarted = await fixture(inventory);
  const messaging = await import('./features/messaging');
  const warm = await messaging.readLiveInboxMessagePreview(restarted, scopeId);
  await warm?.unlock?.();
  expect((await import('./threadPreviewMemory')).readThreadPreview(warm?.encrypted_thread_preview)).toBe('Fixture message');
  expect(epoch).toHaveBeenCalledTimes(2); // Send generation and fresh audience on device restore.
  expect(paid).toHaveBeenCalledOnce();
  expect(copy).not.toHaveBeenCalled();

  vi.resetModules();
  epoch.mockResolvedValue({ Err: 'Current membership required' });
  const denied = await (await import('./features/messaging')).readLiveInboxMessagePreview(await fixture(inventory), scopeId);
  await expect(denied?.unlock?.()).rejects.toThrow('Current membership required');
  expect((await import('./threadPreviewMemory')).readThreadPreview(denied?.encrypted_thread_preview)).toBeUndefined();
  expect(paid).toHaveBeenCalledOnce();
});

it('restores both account keys while an unrelated roster vault read is blocked', async () => {
  const ctx = await fixture();
  const relayId = ctx.target.canisterIds.pii_access_control;
  const { AccountWrappingKey } = await import('./accountWrappingKey');
  const { devNativeVetKeySlot } = await import('./devNativeVetKeyCache');
  const owner = ctx.identity.getPrincipal();
  const derive = vi.fn(async (transport: Uint8Array) => ({
    Ok: encryptedFixtureKey(encoder.encode(`${owner.toText()}\u001f1`), transport),
  }));
  const relay = { publicKey: async () => ({ Ok: publicBytes }), derive };
  const purposes = [{ kind: 'dm-sign-in' }, { kind: 'pii-recovery' }] as const;
  const createRoots = (session: FeatureBackendContext) => purposes.map(purpose => new AccountWrappingKey(relay, owner, purpose.kind,
    devNativeVetKeySlot(session.identity, session.target, relayId, purpose)));
  await Promise.all(createRoots(ctx).map(key => key.unlock()));
  await vi.waitFor(() => expect(mock.set).toHaveBeenCalledTimes(2));
  const renewed = await fixture();
  let unblock!: () => void;
  const rosterBlocked = new Promise<void>(resolve => { unblock = resolve; });
  mock.get.mockImplementationOnce(async () => { await rosterBlocked; return null; });
  const roster = devNativeVetKeySlot(renewed.identity, renewed.target, relayId, { kind: 'legacy-child-name', child: 'child-fixture' })!;
  const rosterRead = roster.read();
  try {
    await vi.waitFor(() => expect(mock.get).toHaveBeenLastCalledWith(expect.stringContaining('device-child-name'), false, false));
    await Promise.all(createRoots(renewed).map(key => key.unlock()));
    expect(derive).toHaveBeenCalledTimes(2); // Cold only, one per purpose.
  } finally {
    unblock();
    await rosterRead;
  }
});

it.each(['thread', 'dm'] as const)('authorizes a saved %s key while its public verifier is still loading', async kind => {
  const ctx = await fixture();
  const { input, publicKey, verified, paid } = await installRelay(ctx, kind);
  const { nativeChatKeyCache } = await import('./nativeChatKeyCache');
  const cache = nativeChatKeyCache(ctx)!;
  await cache.save(kind, input, verified);

  let verify!: (key: typeof publicKey) => void;
  let admit!: () => void;
  const verification = vi.fn(() => new Promise<typeof publicKey>(resolve => { verify = resolve; }));
  const authorization = vi.fn(() => new Promise<void>(resolve => { admit = resolve; }));
  let unlocked = false;
  const opening = cache.restore(kind, input, verification, authorization).then(key => {
    unlocked = true;
    return key;
  });
  await vi.waitFor(() => {
    expect(verification).toHaveBeenCalledOnce();
    expect(authorization).toHaveBeenCalledOnce();
  });
  verify(publicKey);
  expect(unlocked).toBe(false);
  admit();
  expect((await opening)?.serialize()).toEqual(verified.serialize());
  await vi.waitFor(() => {
    const vault = JSON.parse(localStorage.getItem('ignite.opencloud-dev.device-chat-keys.v1.wraps') ?? '{}');
    expect(vault.rows?.[0]?.wrap).toHaveLength(232);
  });
  verification.mockClear();
  expect((await cache.restore(kind, input, verification, async () => {}))?.serialize()).toEqual(verified.serialize());
  expect(verification).not.toHaveBeenCalled();
  expect(paid).not.toHaveBeenCalled();

  await expect(cache.restore(kind, input, async () => publicKey, async () => {
    throw new Error('Current membership required');
  })).rejects.toThrow('Current membership required');
  expect(paid).not.toHaveBeenCalled();
});

it.each([['ios', dev], ['android', dev], ['ios', prod], ['android', prod]] as const)(
  'keeps a failed public verification read from spending a PII recovery derivation on %s', async (platform, inventory) => {
  mock.platform = platform;
  vi.stubEnv('IGNITE_LIVE_PROD_VETKEY_RECOVERY', '1');
  const connect = () => fixture(inventory);
  const { AccountWrappingKey } = await import('./accountWrappingKey');
  const { devNativeVetKeySlot } = await import('./devNativeVetKeyCache');
  const first = await connect();
  const relayId = first.target.canisterIds.pii_access_control;
  const owner = first.identity.getPrincipal();
  const input = encoder.encode(owner.toText() + '\u001f1');
  const publicKey = vi.fn(async () => ({ Ok: publicBytes }));
  const derive = vi.fn(async (transport: Uint8Array) => ({ Ok: encryptedFixtureKey(input, transport) }));
  const open = (ctx: FeatureBackendContext) => new AccountWrappingKey(
    { publicKey, derive }, owner, 'PII recovery',
    devNativeVetKeySlot(ctx.identity, ctx.target, relayId, { kind: 'pii-recovery' }),
  );

  const original = await open(first).unlock();
  await vi.waitFor(() => expect(mock.set).toHaveBeenCalledOnce());
  expect(derive).toHaveBeenCalledOnce();

  publicKey.mockClear().mockRejectedValueOnce(Error('Public verification read failed'));
  const renewed = open(await connect());
  expect((await renewed.unlock()).serialize()).toEqual(original.serialize());
  expect(publicKey).toHaveBeenCalledTimes(2);
  expect(derive).toHaveBeenCalledOnce();

  publicKey.mockClear().mockRejectedValueOnce(Error('Public verification read failed'))
    .mockRejectedValueOnce(Error('Public verification retry failed'));
  const offline = open(await connect());
  await expect(offline.unlock()).rejects.toThrow('Public verification retry failed');
  expect(publicKey).toHaveBeenCalledTimes(2);
  expect(derive).toHaveBeenCalledOnce();
  expect((await offline.unlock()).serialize()).toEqual(original.serialize());
  expect(derive).toHaveBeenCalledOnce();

  const retired = open(await connect());
  publicKey.mockClear().mockImplementationOnce(async () => {
    retired.close();
    throw Error('Connection closed while checking the public key');
  });
  await expect(retired.unlock()).rejects.toThrow('PII recovery session ended');
  expect(publicKey).toHaveBeenCalledOnce();
  expect(derive).toHaveBeenCalledOnce();

  localStorage.clear();
  mock.values.clear();
  publicKey.mockClear().mockRejectedValueOnce(Error('Cold public verification read failed'));
  expect((await open(await connect()).unlock()).serialize()).toEqual(original.serialize());
  expect(publicKey).toHaveBeenCalledTimes(2);
  expect(derive).toHaveBeenCalledTimes(2); // Only one additional paid key on the cold device.
});

it('allows a portable recovery read to finish after the device vault deadline', async () => {
  const { withinChatVaultBudget, withinPortableChatKeyBudget } = await import('./nativeChatKeyVault');
  vi.useFakeTimers();
  try {
    const slowRead = new Promise<string>(resolve => setTimeout(() => resolve('copy'), 1_750));
    const device = withinChatVaultBudget(slowRead);
    const portable = withinPortableChatKeyBudget(slowRead);
    await vi.advanceTimersByTimeAsync(1_750);
    await expect(device).resolves.toBeUndefined();
    await expect(portable).resolves.toBe('copy');

    const unavailable = withinPortableChatKeyBudget(new Promise<never>(() => {}));
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(unavailable).resolves.toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it.each([['ios', dev, 0], ['android', dev, 0], ['ios', prod, 0], ['android', prod, 1]] as const)(
  'recovers team, club and group history with one account derivation after device loss on %s', async (platform, inventory, group) => {
  mock.platform = platform;
  vi.stubEnv('IGNITE_LIVE_DEV_NATIVE_THREAD_RECOVERY', '1');
  vi.stubEnv('IGNITE_LIVE_PROD_VETKEY_RECOVERY', '1');
  vi.stubEnv('IGNITE_LIVE_PROD_THREAD_VETKEYS', '1');
  vi.stubEnv('IGNITE_LIVE_PROD_CHAT_KEY_REUSE', '1');
  const connect = () => fixture(inventory, account, group);
  const first = await connect();
  const authority = Principal.fromText(first.target.canisterIds.messaging_domain);
  const relay = Principal.fromText(first.target.canisterIds.pii_access_control);
  const owner = first.identity.getPrincipal().toText();
  const copies = new Map<string, Uint8Array>();
  const copySlot = (accountId: string, id: string, generation: bigint) => JSON.stringify([accountId, id, String(generation)]);
  let allowed = true;
  const threadDerivation = vi.fn();
  const accountDerivation = vi.fn();
  const readCopy = vi.fn();
  mock.messaging.mockResolvedValue({ canisterId: authority, actor: { read_thread_encryption_epoch: epoch } });
  mock.pii.mockImplementation(async (target: FeatureBackendContext['target'], identity: FeatureBackendContext['identity']) => {
    const caller = identity.getPrincipal().toText();
    const member = () => allowed && caller === owner;
    return { canisterId: Principal.fromText(target.canisterIds.pii_access_control), actor: {
      get_thread_vetkey_public_key: () => ({ Ok: publicBytes }),
      get_dev_pii_recovery_public_key: () => ({ Ok: publicBytes }),
      get_dev_pii_recovery_vetkey: (transport: Uint8Array) => {
        expect(target.canisterIds.pii_access_control).toBe(inventory.groups[0].canisterIds.pii_access_control);
        accountDerivation(caller);
        return { Ok: encryptedFixtureKey(encoder.encode(`${caller}\u001f1`), transport) };
      },
      get_thread_vetkey: (_authority: Principal, id: string, generation: bigint, transport: Uint8Array) => {
        if (!member()) return { Err: 'Current membership required' };
        threadDerivation(id, generation);
        return { Ok: encryptedFixtureKey(encoder.encode([authority.toText(), id, String(generation)].join('\u001f')), transport) };
      },
      read_thread_key_copy: async (_authority: Principal, id: string, generation: bigint) => {
        expect(target.canisterIds.pii_access_control).toBe(relay.toText());
        readCopy(caller, id, generation);
        const value = copies.get(copySlot(caller, id, generation));
        if (value && !member()) return { Err: 'Current membership required' };
        return { Ok: value ? [value] : [] };
      },
      save_thread_key_copy: (_authority: Principal, id: string, generation: bigint, value: Uint8Array) => {
        if (!member() || value.length !== 84) return { Err: 'Current membership required' };
        copies.set(copySlot(caller, id, generation), value);
        return { Ok: null };
      },
    } };
  });

  let thread = await import('./threadEncryption');
  const messages = await Promise.all(['team', 'club', 'group'].map(async conversation => {
    const binding = { conversation, author: first.identity.getPrincipal(), key: 'history' };
    const text = `Legacy encrypted ${conversation} message`;
    const ciphertext = await thread.encryptThreadText(first, authority, binding, text);
    return { binding, text, ciphertext };
  }));
  const readHistory = async (ctx: FeatureBackendContext) => {
    for (const { binding, text, ciphertext } of messages) {
      expect(await thread.decryptThreadText(ctx, authority, binding, ciphertext)).toBe(text);
    }
  };
  await readHistory(first);
  await vi.waitFor(() => expect(copies.size).toBe(3));
  expect(threadDerivation).toHaveBeenCalledTimes(3);
  expect(accountDerivation).toHaveBeenCalledOnce();

  localStorage.clear();
  mock.values.clear();
  vi.resetModules();
  thread = await import('./threadEncryption');
  await readHistory(await connect());
  await vi.waitFor(() => expect(pendingRows(inventory.environment)).toBe(3));
  expect(threadDerivation).toHaveBeenCalledTimes(3);
  expect(accountDerivation).toHaveBeenCalledTimes(2);

  vi.resetModules();
  thread = await import('./threadEncryption');
  readCopy.mockClear();
  await readHistory(await connect());
  expect(readCopy).not.toHaveBeenCalled();
  expect(accountDerivation).toHaveBeenCalledTimes(2);

  await (await import('./nativeChatKeyVault')).clearNativeChatKeyCache();
  vi.resetModules();
  thread = await import('./threadEncryption');
  await readHistory(await connect());
  expect(readCopy).toHaveBeenCalledTimes(3);
  expect(threadDerivation).toHaveBeenCalledTimes(3);
  expect(accountDerivation).toHaveBeenCalledTimes(2);

  const [historical] = messages;
  vi.resetModules();
  thread = await import('./threadEncryption');
  await expect(thread.decryptThreadText(await fixture(inventory, Ed25519KeyIdentity.generate(), group), authority,
    historical.binding, historical.ciphertext)).rejects.toThrow('Current membership required');
  expect(accountDerivation).toHaveBeenCalledTimes(2);

  localStorage.clear();
  mock.values.clear();
  allowed = false;
  vi.resetModules();
  thread = await import('./threadEncryption');
  const retainedAccount = await connect();
  await expect(thread.decryptThreadText(retainedAccount, authority, historical.binding, historical.ciphertext))
    .rejects.toThrow('Read portable chat key failed: Current membership required');
  expect(threadDerivation).toHaveBeenCalledTimes(3);
  expect(accountDerivation).toHaveBeenCalledTimes(2);

  allowed = true;
  const slot = copySlot(owner, historical.binding.conversation, 1n);
  const wrongScope = copies.get(copySlot(owner, 'group', 1n))!;
  copies.set(slot, wrongScope);
  await expect(thread.decryptThreadText(retainedAccount, authority, historical.binding, historical.ciphertext)).resolves.toBe(historical.text);
  await vi.waitFor(() => expect(copies.get(slot)).not.toBe(wrongScope));
  expect(threadDerivation).toHaveBeenCalledTimes(4);
});

it.each(['ios', 'android'])('extends only the DEV DM cache and still checks access on %s', async platform => {
  mock.platform = platform;
  const dayMs = 24 * 60 * 60 * 1000;
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  const initial = await fixture();
  const { authority, input, publicKey, paid } = await installRelay(initial, 'dm');
  const thread = await installRelay(initial, 'thread');
  const authorize = vi.fn().mockResolvedValue(undefined);
  const service: DmKeyService = {
    get_dm_vetkey: paid, get_dm_vetkey_public_key: async () => ({ Ok: publicKey.publicKeyBytes() }),
  };
  const sender = initial.identity.getPrincipal().toText();
  const open = async (ctx: FeatureBackendContext) => {
    const { nativeChatKeyCache } = await import('./nativeChatKeyCache');
    const { VetKeysDmSession } = await import('./privateChat/vetkeysDmSession');
    const cache = nativeChatKeyCache(ctx)!;
    return { cache, session: new VetKeysDmSession(authority, sender, service, { cache, authorize }) };
  };
  const { cache, session } = await open(initial);
  await cache.save('thread', thread.input, thread.verified);
  const body = await session.encrypt(scopeId, 'message', encoder.encode('DEV DM history'));
  await vi.waitFor(() => expect(pendingRows(dev.environment)).toBe(2));
  expect(paid).toHaveBeenCalledOnce();

  clock.mockReturnValue(start + 31 * dayMs);
  vi.resetModules();
  const returning = await open(await fixture());
  const read = () => returning.session.decrypt(scopeId, 'message', sender, body);
  expect(new TextDecoder().decode(await read())).toBe('DEV DM history');
  expect(authorize).toHaveBeenCalledExactlyOnceWith(scopeId);
  expect(await returning.cache.restore('thread', thread.input, async () => thread.publicKey, authorize)).toBeUndefined();
  returning.session.invalidate(scopeId);
  authorize.mockRejectedValueOnce(new Error('DM access denied'));
  await expect(read()).rejects.toThrow('DM access denied');
  expect(paid).toHaveBeenCalledOnce();

  clock.mockReturnValue(start + 60 * dayMs);
  const expired = await open(await fixture());
  await expired.session.decrypt(scopeId, 'message', sender, body);
  expect(paid).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(pendingRows(dev.environment)).toBe(1));
  const { retirePrivateProfileSession } = await import('./privateProfileSession');
  retirePrivateProfileSession();
  expect(pendingRows(dev.environment)).toBeUndefined();
  const signedInAgain = await open(await fixture());
  await expect(signedInAgain.cache.restore('dm', input, async () => publicKey, authorize)).resolves.toBeUndefined();
});

it.each(prodCases)('reuses a PROD DM key on $name, denies blocked access and expires the copy at 30 days', async ({ platform, group }) => {
  mock.platform = platform;
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  vi.stubEnv('IGNITE_LIVE_PROD_CHAT_KEY_REUSE', '1');
  const initial = await fixture(prod, account, group);
  const { authority, publicKey, paid } = await installRelay(initial, 'dm');
  const authorize = vi.fn().mockResolvedValue(undefined);
  let { nativeChatKeyCache } = await import('./nativeChatKeyCache');
  let { VetKeysDmSession } = await import('./privateChat/vetkeysDmSession');
  const verification = vi.fn(async () => ({ Ok: publicKey.publicKeyBytes() }));
  const service: DmKeyService = { get_dm_vetkey: paid, get_dm_vetkey_public_key: verification };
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
  expect(verification).toHaveBeenCalledOnce();
  clock.mockReturnValue(start + 30 * 24 * 60 * 60 * 1000);
  const expired = nativeChatKeyCache(await fixture(prod, account, group))!;
  const input = encoder.encode(`${authority.toText()}\u001f${scopeId}`);
  await expect(expired.restore('dm', input, async () => publicKey, authorize)).resolves.toBeUndefined();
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
