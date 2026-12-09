import { beforeEach, expect, it, vi } from 'vitest';
import type { FeatureBackendContext } from '../featureRouter';
import { retirePrivateProfileSession } from '../privateProfileSession';
import { resolveLivePiiTextBatch } from './vault';

const mocks = vi.hoisted(() => ({ read: vi.fn(), keys: vi.fn(), decrypt: vi.fn() }));
vi.mock('../domains', () => ({ connectLivePiiAccessControl: async () => ({
  actor: { get_encrypted_pii_batch: mocks.read },
}) }));
vi.mock('../piiVetKeys', () => ({ fetchPiiVetKeys: mocks.keys, parseSharedCiphertext: () => null }));
vi.mock('../vaultUploadRecovery', () => ({ scheduleVaultUploadRecovery: vi.fn() }));
vi.mock('../vaultUploadIntentRecovery', () => ({ reconcileVaultUploadIntent: vi.fn() }));
vi.mock('../vaultBackupWriter', () => ({ writeVaultBackupChunks: vi.fn() }));
vi.mock('@icp-sdk/vetkeys', () => ({ IbeCiphertext: { deserialize: () => ({ decrypt: mocks.decrypt }) } }));

const ctx = { identity: {}, target: { host: 'https://example.invalid', canisterIds: { pii_access_control: 'fixture' } } } as unknown as FeatureBackendContext;
const child = 'child-own-1-201';
const row = { pii_id: child, field_id: 'name', ciphertext: [1] };
const read = (ids = [child]) => resolveLivePiiTextBatch(ctx, ids, 'name', 'Read team roster', 'Team player names');

beforeEach(() => {
  vi.resetAllMocks();
  mocks.keys.mockResolvedValue(new Map([[child, 'verified-key']]));
  mocks.decrypt.mockImplementation(() => new TextEncoder().encode('Player A'));
});

it('only offers the authorized child row to the name key cache', async () => {
  mocks.read.mockResolvedValue({ Ok: [row] });
  await expect(read([child, 'child-own-2-201'])).resolves.toEqual(new Map([[child, 'Player A']]));
  expect(mocks.keys).toHaveBeenCalledExactlyOnceWith(ctx, [child], 'name', {
    authorizedLegacyChildNames: true, assertActive: expect.any(Function),
  });
});

it('never consults the key cache when the current account has no readable record', async () => {
  mocks.read.mockResolvedValue({ Ok: [] });
  await expect(read()).resolves.toEqual(new Map());
  expect(mocks.keys).not.toHaveBeenCalled();
});

it('discards a retired account read even when a cached key arrives successfully', async () => {
  mocks.read.mockResolvedValue({ Ok: [row] });
  mocks.keys.mockImplementation(async () => {
    retirePrivateProfileSession();
    return new Map([[child, 'verified-key']]);
  });
  await expect(read()).resolves.toEqual(new Map());
  expect(mocks.decrypt).not.toHaveBeenCalled();
});
