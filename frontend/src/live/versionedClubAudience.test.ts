import { Principal } from '@icp-sdk/core/principal';
import { beforeEach, expect, it, vi } from 'vitest';
import type { FeatureBackendContext } from './featureRouter';
import { capturePrivateProfileSession, retirePrivateProfileSession } from './privateProfileSession';
import { connectVersionedClubAudience } from './versionedClubAudience';

const mocks = vi.hoisted(() => ({ read: vi.fn(), unlock: vi.fn(), open: vi.fn() }));
const canisterId = Principal.fromText('him2v-zqaaa-aaac5-aadta-cai');
const principal = Principal.fromUint8Array(Uint8Array.of(1, 1));
const actor = { read_versioned_club_audience: mocks.read };
vi.mock('./domains', () => ({ connectLiveClubDomain: async () => ({ actor, canisterId }) }));
vi.mock('./opencloudEnvironment', () => ({ opencloudEnvironment: () => 'opencloud-dev' }));
vi.mock('./devPiiRecovery', () => ({ getDevPiiWrappingKey: async () => ({ unlock: mocks.unlock }) }));
vi.mock('./accountEncryptionContent', () => ({ openEncryptedAudience: mocks.open }));

const context: FeatureBackendContext = {
  identity: { getPrincipal: () => principal, transformRequest: async request => request },
  target: {
    provider: 'icp', alias: 'fixture', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
    networkKind: 'cloud_engine', deploymentClass: 'cloud_engine',
    canisterIds: { club_domain: canisterId.toText(), pii_access_control: 'ekzhk-jaaaa-aaac5-aadya-cai' },
  },
};

const reply = { Ok: [{ epoch: 3n, ciphertext: new Uint8Array(200) }] };
const cipher = { encrypt: vi.fn(), decrypt: vi.fn() };

beforeEach(() => {
  retirePrivateProfileSession();
  vi.resetAllMocks();
  mocks.read.mockResolvedValue(reply);
  mocks.open.mockResolvedValue(cipher);
});

it('shares concurrent authorisation and opening for one audience without retaining the result', async () => {
  const guard = capturePrivateProfileSession();
  const first = await connectVersionedClubAudience(context, 'club', 'photos', guard);
  const second = await connectVersionedClubAudience(context, 'club', 'photos', guard);
  await expect(Promise.all([first.open(3n), second.open(3n)])).resolves.toEqual([cipher, cipher]);
  expect(mocks.read).toHaveBeenCalledOnce();
  expect(mocks.open).toHaveBeenCalledOnce();
  mocks.read.mockResolvedValueOnce({ Err: 'Access removed' });
  await expect(first.open(3n)).rejects.toThrow('Access removed');
  expect(mocks.read).toHaveBeenCalledTimes(2);
});

it('rejects an authorisation completed after sign-out without opening a key', async () => {
  const audience = await connectVersionedClubAudience(context, 'club', 'names', capturePrivateProfileSession());
  const opening = audience.open(3n);
  retirePrivateProfileSession();
  await expect(opening).rejects.toThrow('Private profile session retired');
  expect(mocks.unlock).not.toHaveBeenCalled();
});
