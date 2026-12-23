import { Principal } from '@icp-sdk/core/principal';
import { DerivedPublicKey, VetKey } from '@icp-sdk/vetkeys';
import { beforeEach, expect, it, vi } from 'vitest';
import { devPiiRecovery } from './devPiiRecovery';
import type { FeatureBackendContext } from './featureRouter';
import { retirePrivateProfileSession } from './privateProfileSession';

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  slot: vi.fn(),
  createKey: vi.fn(),
  unlock: vi.fn(),
  encrypt: vi.fn(),
  decrypt: vi.fn(),
}));

vi.mock('./domains', () => ({ connectLivePiiAccessControl: mocks.connect }));
vi.mock('./opencloudEnvironment', () => ({
  opencloudEnvironment: () => 'opencloud-dev', prodVetKeyRecoveryEnabled: () => false,
}));
vi.mock('./devNativeVetKeyCache', () => ({ devNativeVetKeySlot: mocks.slot }));
vi.mock('./accountWrappingKey', () => ({
  AccountWrappingKey: class {
    constructor() { mocks.createKey(); }
    unlock = mocks.unlock;
  },
}));

const relay = 'ekzhk-jaaaa-aaac5-aadya-cai';
const otherRelay = 'fjvom-5yaaa-aaac5-aad6q-cai';
const principal = Principal.fromUint8Array(Uint8Array.of(1, 1));
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
// Synthetic test vector for the account input used by the SDK fixture.
const publicKey = DerivedPublicKey.deserialize(bytes('ad05ceb0be53d2624a796a7a033aec59d9463c18d672c451ec4f2e679daef882cab7d8dd88789065156a1340ca9d42650ef786ebdcda12e142a32f091307f2fedf52f6c36beb278b0007a03ad81bf9fee3710a04928e43e541d02c9be44722e8'));
const fixtureKey = VetKey.deserialize(bytes('97bf50fb11354aa75fff9cef30428f68a95c4162c20bd481c0208d1c1cfa2da096c48f1efab4c2b9cb117fa7c50d67a7'));
const input = new TextEncoder().encode(principal.toText() + '\u001f1');
const actor = { read_dev_pii_recovery_wrap: mocks.read, save_dev_pii_recovery_wrap: mocks.save };
const context: FeatureBackendContext = {
  identity: { getPrincipal: () => principal, transformRequest: async request => request },
  target: {
    provider: 'icp', alias: 'fixture', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
    networkKind: 'cloud_engine', deploymentClass: 'cloud_engine',
    canisterIds: { pii_access_control: relay, identity_access: 'h5lly-yyaaa-aaac5-aadqq-cai' },
  },
};
const photo = () => devPiiRecovery(context, relay, actor, { club_photo: 'test-club' }, input, async () => publicKey)!;

beforeEach(() => {
  retirePrivateProfileSession();
  vi.resetAllMocks();
  mocks.slot.mockReturnValue({ assertActive: async () => {} });
  mocks.connect.mockResolvedValue({ actor: {}, canisterId: Principal.fromText(relay) });
  mocks.read.mockResolvedValue({ Ok: [new Uint8Array(84)] });
  mocks.decrypt.mockImplementation(async () => Uint8Array.from(fixtureKey.serialize()));
  mocks.encrypt.mockResolvedValue(new Uint8Array(84));
  mocks.save.mockResolvedValue({ Ok: null });
  mocks.unlock.mockResolvedValue({ asDerivedKeyMaterial: async () => ({ encryptMessage: mocks.encrypt, decryptMessage: mocks.decrypt }) });
});

it('shares one recovery object across owning relays while binding wraps to their source', async () => {
  const other = { ...context, target: { ...context.target, canisterIds: { ...context.target.canisterIds, pii_access_control: otherRelay } } };
  const names = devPiiRecovery(other, otherRelay, actor, { own_display_name: null }, input, async () => publicKey)!;
  await expect(Promise.all([photo().restore(), names.restore()]).then(keys => keys.map(key => key?.serialize())))
    .resolves.toEqual([fixtureKey.serialize(), fixtureKey.serialize()]);
  expect(mocks.createKey).toHaveBeenCalledOnce();
  expect(mocks.connect).toHaveBeenCalledOnce();
  const sources = mocks.decrypt.mock.calls.map(call => JSON.parse(call[2])[2]);
  expect(sources.sort()).toEqual([relay, otherRelay].sort());
});

it('requires an authorised existing copy or a separately verified legacy key before unlocking', async () => {
  const empty = photo();
  mocks.read.mockResolvedValueOnce({ Ok: [] });
  await expect(empty.restore()).resolves.toBeUndefined();
  expect(mocks.unlock).not.toHaveBeenCalled();
  await empty.save(fixtureKey);
  expect(mocks.save).toHaveBeenCalledOnce();
  mocks.read.mockResolvedValueOnce({ Err: 'Access removed' });
  const denied = photo();
  await expect(denied.restore()).resolves.toBeUndefined();
  await denied.save(fixtureKey);
  expect(mocks.save).toHaveBeenCalledOnce();
});
