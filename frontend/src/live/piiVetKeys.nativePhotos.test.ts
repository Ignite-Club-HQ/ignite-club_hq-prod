import { Principal } from '@icp-sdk/core/principal';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FeatureBackendContext } from './featureRouter';
import { clearPiiVetKeyCache, fetchClubMediaVetKey, fetchPiiVetKeys, fetchSharedAudienceVetKey, piiIbeIdentity } from './piiVetKeys';
import { retirePrivateProfileSession } from './privateProfileSession';

const mocks = vi.hoisted(() => ({
  access: vi.fn(), derivePhoto: vi.fn(), deriveRecords: vi.fn(), deriveNameAudience: vi.fn(), deriveShared: vi.fn(),
  publicKey: vi.fn(), verify: vi.fn(), decrypt: vi.fn(),
  restore: vi.fn(), save: vi.fn(), assertActive: vi.fn(), slot: vi.fn(),
}));

vi.mock('./domains', () => ({
  connectLivePiiAccessControl: async (target: FeatureBackendContext['target']) => ({
    canisterId: Principal.fromText(target.canisterIds.pii_access_control),
    actor: {
      read_dev_cached_pii_audience_access: mocks.access, get_club_media_vetkey: mocks.derivePhoto,
      get_encrypted_pii_vetkeys_batch: mocks.deriveRecords, get_private_profile_name_vetkeys_batch: mocks.deriveNameAudience,
      get_shared_audience_vetkey: mocks.deriveShared,
      pii_vetkey_verification_key: mocks.publicKey,
    },
  }),
}));
vi.mock('./deviceMediaCache', () => ({
  loadStoredClubKey: () => null, storeClubKey: vi.fn(), forgetStoredClubKey: vi.fn(), clearDeviceCachedPhotos: vi.fn(),
}));
vi.mock('./mediaDecrypt', () => ({ clearIcpPhotoResolutionCache: vi.fn() }));
vi.mock('./devNativeVetKeyCache', async importOriginal => ({
  ...await importOriginal<typeof import('./devNativeVetKeyCache')>(),
  devNativeVetKeyCacheEnabled: () => true,
  devNativeVetKeySlot: mocks.slot,
}));
vi.mock('@icp-sdk/vetkeys', () => ({
  DerivedPublicKey: { deserialize: () => 'BLS-public-key' },
  EncryptedVetKey: { deserialize: () => ({ decryptAndVerify: mocks.decrypt }) },
  VetKey: { deserialize: () => ({ restored: true }) },
  TransportSecretKey: { random: () => ({ publicKeyBytes: () => new Uint8Array(48) }) },
  verifyBlsSignature: mocks.verify,
}));

const principal = Principal.fromText('rrkah-fqaaa-aaaaa-aaaaq-cai');
const renewedContext = (): FeatureBackendContext => ({
  identity: { getPrincipal: () => principal, transformRequest: async request => request },
  target: {
    provider: 'icp', alias: 'synthetic', networkKind: 'cloud_engine', deploymentClass: 'cloud_engine',
    host: 'https://synthetic.example', canisterIds: { pii_access_control: principal.toText() },
  },
});
const relayKey = { serialize: () => new Uint8Array(48).fill(7) };

beforeEach(() => {
  clearPiiVetKeyCache();
  vi.resetAllMocks();
  mocks.slot.mockReturnValue({ read: mocks.restore, save: mocks.save, assertActive: mocks.assertActive });
  mocks.restore.mockImplementation(async () => new Uint8Array(48).fill(7));
  mocks.access.mockResolvedValue(true);
  mocks.verify.mockReturnValue(true);
  mocks.publicKey.mockResolvedValue(new Uint8Array(96));
  mocks.derivePhoto.mockResolvedValue({ Ok: new Uint8Array(192) });
  mocks.deriveRecords.mockResolvedValue({ Ok: [[new Uint8Array(192)]] });
  mocks.deriveNameAudience.mockResolvedValue({ Ok: [[new Uint8Array(192)]] });
  mocks.deriveShared.mockResolvedValue({ Ok: new Uint8Array(192) });
  mocks.decrypt.mockReturnValue(relayKey);
});

afterEach(() => vi.useRealTimers());

const childNames = { kind: 'clubchildren' as const, scope: 'club-a', club: 'club-a' };

it('reuses an authorized legacy child key by exact record and declines reuse on ordinary key reads', async () => {
  const ctx = renewedContext();
  const child = 'child-own-1-201';
  await expect(fetchPiiVetKeys(ctx, [child], 'name', { authorizedLegacyChildNames: true }))
    .resolves.toEqual(new Map([[child, { restored: true }]]));
  expect(mocks.slot).toHaveBeenCalledWith(ctx.identity, ctx.target, principal.toText(), { kind: 'legacy-child-name', child });
  expect(mocks.verify).toHaveBeenCalledWith('BLS-public-key', piiIbeIdentity(child, 'name'), expect.any(Uint8Array));
  expect(mocks.deriveRecords).not.toHaveBeenCalled();

  clearPiiVetKeyCache();
  await fetchPiiVetKeys(ctx, [child], 'name', { fresh: true, authorizedLegacyChildNames: true });
  expect(mocks.slot).toHaveBeenCalledOnce();
  expect(mocks.deriveRecords).toHaveBeenCalledTimes(1);
});

it('counts two uncached roster unlocks versus one with DEV legacy-name reuse after renewal', async () => {
  const child = 'child-own-1-201';
  for (let visit = 0; visit < 2; visit++) {
    clearPiiVetKeyCache();
    await fetchPiiVetKeys(renewedContext(), [child], 'name');
  }
  expect(mocks.deriveRecords).toHaveBeenCalledTimes(2);

  mocks.deriveRecords.mockClear();
  mocks.restore.mockResolvedValueOnce(undefined);
  for (let visit = 0; visit < 2; visit++) {
    clearPiiVetKeyCache();
    await fetchPiiVetKeys(renewedContext(), [child], 'name', { authorizedLegacyChildNames: true });
  }
  expect(mocks.deriveRecords).toHaveBeenCalledOnce();
  expect(mocks.save).toHaveBeenCalledOnce();
});

it('restores a shared child-name key after renewal and checks live access at lease expiry', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const ctx = renewedContext();
  const first = fetchSharedAudienceVetKey(ctx, childNames);
  expect(fetchSharedAudienceVetKey(ctx, childNames)).toBe(first);
  await expect(first).resolves.toEqual({ restored: true });
  const renewed = renewedContext();
  await expect(fetchSharedAudienceVetKey(renewed, childNames)).resolves.toEqual({ restored: true });
  expect(mocks.verify).toHaveBeenCalledWith('BLS-public-key', piiIbeIdentity('clubchildren:club-a', 'shared'), expect.any(Uint8Array));
  expect(mocks.access).toHaveBeenCalledTimes(2);
  expect(mocks.access).toHaveBeenLastCalledWith('clubchildren', 'club-a');

  vi.setSystemTime(Date.now() + 60_000);
  mocks.access.mockResolvedValue(false);
  await expect(fetchSharedAudienceVetKey(renewed, childNames)).rejects.toThrow('Shared audience access changed');
  expect(mocks.access).toHaveBeenCalledTimes(3);
  expect(mocks.deriveShared).not.toHaveBeenCalled();
});

it('does one paid cold child-name unlock and clears pending disclosure on session retirement', async () => {
  mocks.restore.mockResolvedValueOnce(undefined);
  const ctx = renewedContext();
  await expect(fetchSharedAudienceVetKey(ctx, childNames)).resolves.toEqual(relayKey);
  expect(mocks.deriveShared).toHaveBeenCalledExactlyOnceWith('clubchildren', 'club-a', expect.any(Uint8Array));
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith(relayKey);

  let respond!: (allowed: boolean) => void;
  mocks.access.mockImplementationOnce(() => new Promise<boolean>(resolve => { respond = resolve; }));
  const pending = fetchSharedAudienceVetKey(renewedContext(), childNames);
  const rejected = expect(pending).rejects.toThrow('session retired');
  await vi.waitFor(() => expect(mocks.access).toHaveBeenCalledOnce());
  retirePrivateProfileSession();
  respond(true);
  await rejected;
  expect(mocks.deriveShared).toHaveBeenCalledOnce();
});

it('does not use the native child-name vault for team or role-scoped keys', async () => {
  const ctx = renewedContext();
  await fetchSharedAudienceVetKey(ctx, { kind: 'teamnames', scope: 'team-a', club: 'club-a' });
  await fetchSharedAudienceVetKey(ctx, { kind: 'vaultrole', scope: 'club-a||manager', club: 'club-a' });
  expect(mocks.slot).not.toHaveBeenCalled();
  expect(mocks.deriveShared).toHaveBeenCalledTimes(2);
});

it('reuses a verified club photo key after renewal with one live access check for concurrent opens', async () => {
  const ctx = renewedContext();
  const first = fetchClubMediaVetKey(ctx, 'club-a');
  expect(fetchClubMediaVetKey(ctx, 'club-a')).toBe(first);
  await expect(first).resolves.toEqual({ restored: true });
  expect(mocks.access).toHaveBeenCalledExactlyOnceWith('club_media', 'club-a');
  const renewed = renewedContext();
  await expect(fetchClubMediaVetKey(renewed, 'club-a')).resolves.toEqual({ restored: true });
  expect(mocks.access).toHaveBeenCalledTimes(2);
  expect(mocks.verify).toHaveBeenCalledWith('BLS-public-key', piiIbeIdentity('clubmedia:club-a', 'blob'), expect.any(Uint8Array));
  expect(mocks.derivePhoto).not.toHaveBeenCalled();
});

it('checks membership when a native photo access lease expires and refuses a removed member', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const ctx = renewedContext();
  await fetchClubMediaVetKey(ctx, 'club-a');
  vi.setSystemTime(Date.now() + 60_000);
  mocks.access.mockResolvedValue(false);
  await expect(fetchClubMediaVetKey(ctx, 'club-a')).rejects.toThrow('Club photo access changed');
  expect(mocks.access).toHaveBeenCalledTimes(2);
  expect(mocks.restore).toHaveBeenCalledOnce();
  expect(mocks.derivePhoto).not.toHaveBeenCalled();
});

it('uses a fresh paid relay request on a missing or invalid photo key and saves the verified result', async () => {
  mocks.restore.mockResolvedValueOnce(undefined);
  mocks.verify.mockReturnValueOnce(false);
  const ctx = renewedContext();
  await expect(fetchClubMediaVetKey(ctx, 'club-a')).resolves.toEqual(relayKey);
  await expect(fetchClubMediaVetKey(ctx, 'club-b')).resolves.toEqual(relayKey);
  expect(mocks.access).not.toHaveBeenCalled();
  expect(mocks.derivePhoto).toHaveBeenCalledTimes(2);
  expect(mocks.save).toHaveBeenCalledTimes(2);
});

it('rejects a held photo access reply after account retirement', async () => {
  let allow!: (allowed: boolean) => void;
  mocks.access.mockImplementation(() => new Promise<boolean>(resolve => { allow = resolve; }));
  const photo = fetchClubMediaVetKey(renewedContext(), 'club-a');
  const result = expect(photo).rejects.toThrow('session retired');
  await vi.waitFor(() => expect(mocks.access).toHaveBeenCalledOnce());
  retirePrivateProfileSession();
  allow(true);
  await result;
  expect(mocks.derivePhoto).not.toHaveBeenCalled();
});

it('restores only an explicitly retained own display name and freshly derives other names', async () => {
  const ctx = renewedContext();
  await expect(fetchPiiVetKeys(ctx, [principal.toText()], 'display_name', { fresh: true, retainOwnKey: true }))
    .resolves.toEqual(new Map([[principal.toText(), { restored: true }]]));
  expect(mocks.deriveRecords).not.toHaveBeenCalled();
  await fetchPiiVetKeys(ctx, ['another-account'], 'display_name', {
    audience: { kind: 'club', authority: principal, resource: 'club-a', profile_revision: 1n },
  });
  expect(mocks.slot).toHaveBeenCalledExactlyOnceWith(ctx.identity, ctx.target, principal.toText(), { kind: 'own-display-name' });
  expect(mocks.deriveNameAudience).toHaveBeenCalledOnce();
});
