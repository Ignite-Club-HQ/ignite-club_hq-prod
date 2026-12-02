import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Principal } from '@icp-sdk/core/principal';
import type { FeatureBackendContext } from './featureRouter';

const mocks = vi.hoisted(() => ({ derive: vi.fn(), publicKey: vi.fn(), decrypt: vi.fn() }));
vi.mock('./domains', () => ({ connectLivePiiAccessControl: async (target: { canisterIds: { pii_access_control: string } }) => ({
  canisterId: Principal.fromText(target.canisterIds.pii_access_control),
  actor: { pii_vetkey_verification_key: mocks.publicKey, get_private_profile_app_admin_name_vetkey: mocks.derive },
}) }));
vi.mock('./deviceMediaCache', () => ({ loadStoredClubKey: vi.fn(() => null), storeClubKey: vi.fn(), forgetStoredClubKey: vi.fn(), clearDeviceMediaCaches: vi.fn(), clearDeviceCachedPhotos: vi.fn(), clearStoredDeviceKeys: vi.fn() }));
vi.mock('./mediaDecrypt', () => ({ clearIcpPhotoResolutionCache: vi.fn() }));
vi.mock('@icp-sdk/vetkeys', () => ({
  DerivedPublicKey: { deserialize: () => 'public' },
  EncryptedVetKey: { deserialize: () => ({ decryptAndVerify: mocks.decrypt }) },
  TransportSecretKey: { random: () => ({ publicKeyBytes: () => new Uint8Array(48) }) },
  VetKey: { deserialize: vi.fn() }, IbeCiphertext: {}, IbeIdentity: {}, IbeSeed: {},
}));
import { appAdminNameGeneration, appAdminNamePiiId, clearPiiVetKeyCache, fetchAppAdminNameVetKey } from './piiVetKeys';

const pii = Principal.fromText('rrkah-fqaaa-aaaaa-aaaaq-cai');
const identity = Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai');
// @ts-expect-error -- intentionally narrow fixture
const ctx = { identity: { getPrincipal: () => identity }, target: { host: 'https://engine.example', canisterIds: { pii_access_control: pii.toText() } } } as FeatureBackendContext;
const scope = { kind: 'app_admin' as const, authority: identity, resource: 'all', profile_revision: 0n };

beforeEach(() => {
  clearPiiVetKeyCache();
  vi.clearAllMocks();
  mocks.publicKey.mockResolvedValue([1]);
  mocks.derive.mockResolvedValue({ Ok: { generation: 1n, encrypted_key: [1] } });
  mocks.decrypt.mockReturnValue('admin-key');
});

describe('dedicated app-admin name keys', () => {
  it('uses a distinct generation scope, never a simulated club', () => {
    expect(appAdminNamePiiId(2n)).toBe('appadminnames:2');
    expect(appAdminNameGeneration('vetkey-app-admin-names-v1:2')).toBe(2n);
    expect(appAdminNameGeneration('vetkey-club-names-v1:2')).toBeNull();
    expect(() => appAdminNamePiiId(0n)).toThrow('generation');
  });

  it('coalesces concurrent pages and refresh into one derivation per PII canister', async () => {
    const first = await Promise.all([
      fetchAppAdminNameVetKey(ctx, ['one'], scope, () => {}),
      fetchAppAdminNameVetKey(ctx, ['two'], scope, () => {}),
    ]);
    const later = await fetchAppAdminNameVetKey(ctx, ['three'], scope, () => {});
    expect(mocks.derive).toHaveBeenCalledOnce();
    expect(first[0]).toBe(later);
  });

  it('re-derives only when ciphertext proves a rotated generation', async () => {
    await fetchAppAdminNameVetKey(ctx, ['one'], scope, () => {});
    mocks.derive.mockResolvedValue({ Ok: { generation: 2n, encrypted_key: [2] } });
    const [rotated, alsoRotated] = await Promise.all([
      fetchAppAdminNameVetKey(ctx, ['one'], scope, () => {}, 2n),
      fetchAppAdminNameVetKey(ctx, ['two'], scope, () => {}, 2n),
    ]);
    expect(rotated.generation).toBe(2n);
    expect(rotated).toBe(alsoRotated);
    await expect(fetchAppAdminNameVetKey(ctx, ['one'], scope, () => {}, 1n)).rejects.toThrow('generation changed');
    expect(mocks.derive).toHaveBeenCalledTimes(2);
    expect(mocks.decrypt.mock.calls[1][2]).toEqual(new TextEncoder().encode('appadminnames:2\u001fdisplay_name'));
  });

  it('refuses a mismatched generation instead of repeatedly deriving keys', async () => {
    mocks.derive.mockResolvedValue({ Ok: { generation: 2n, encrypted_key: [2] } });
    await expect(fetchAppAdminNameVetKey(ctx, ['one'], scope, () => {}, 1n)).rejects.toThrow('generation changed');
    expect(mocks.derive).toHaveBeenCalledOnce();
  });

  it('keeps DEV and PROD canister caches isolated', async () => {
    await fetchAppAdminNameVetKey(ctx, ['one'], scope, () => {});
    await fetchAppAdminNameVetKey({ ...ctx, target: { ...ctx.target, canisterIds: { pii_access_control: 'r7inp-6aaaa-aaaaa-aaabq-cai' } } }, ['one'], scope, () => {});
    expect(mocks.derive).toHaveBeenCalledTimes(2);
  });

  it('refuses non-admin scopes and propagates server revocation without caching a key', async () => {
    await expect(fetchAppAdminNameVetKey(ctx, ['one'], { ...scope, kind: 'club' }, () => {})).rejects.toThrow('audience');
    mocks.derive.mockResolvedValue({ Err: 'App admin required' });
    await expect(fetchAppAdminNameVetKey(ctx, ['one'], scope, () => {})).rejects.toThrow('App admin required');
    await expect(fetchAppAdminNameVetKey(ctx, ['one'], scope, () => {})).rejects.toThrow('App admin required');
    expect(mocks.derive).toHaveBeenCalledTimes(2);
  });

  it('fences a held derivation on sign-out', async () => {
    let release: (value: unknown) => void = () => {};
    mocks.derive.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const pending = fetchAppAdminNameVetKey(ctx, ['one'], scope, () => {});
    const rejected = expect(pending).rejects.toThrow('context changed');
    await vi.waitFor(() => expect(mocks.derive).toHaveBeenCalledOnce());
    clearPiiVetKeyCache();
    release({ Ok: { generation: 1n, encrypted_key: [1] } });
    await rejected;
  });
});
