import { webcrypto } from 'node:crypto';
import { Principal } from '@icp-sdk/core/principal';
import { DerivedPublicKey, VetKey } from '@icp-sdk/vetkeys';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DmAccountCrypto, dmAccountEpoch } from './dmAccountCrypto';
import type { _SERVICE } from '@/lab/bindings/messaging_domain/declarations/messaging_domain.did.js';

const devices = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../trustedEncryptionDevice', () => ({ getTrustedEncryptionDevice: (principal: string) => devices.get(principal) }));

// Same synthetic account identities as accountEncryptionContent.test.ts.
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
const publicKey = DerivedPublicKey.deserialize(bytes('b34d64abaf772f82ec083b3fec45e9f8f951dd4d7b98042a8efb05d156dd19bea4d0207e8990602cf2d632c31b9296590dda5a8cfb56576b80a1f9e80905c3003270475e6308f88ddd5fba6c2b42bbff12b135ef9e2dd656470b6986ccb93340'));
const keys = [
  VetKey.deserialize(bytes('a1c7a51337dfe8e847989f26d41f6991c7f5b31aed4e5e7a99e22f3cdc441ac6c951921cd3a6379287b1d224d63fdce8')),
  VetKey.deserialize(bytes('86414a28d3053a72ba3a83f1547489559b09fd7240b8c8a2d666a0313395f727d50b9e7773735fdff883a2994bb840d0')),
];
const [alice, bob, authority] = [1, 2, 3].map(n => Principal.fromUint8Array(Uint8Array.of(n, 1)));

beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => { devices.clear(); vi.unstubAllGlobals(); });

it('requires a trusted device before planning new encryption and fails closed without an audience', async () => {
  const plan = vi.fn(async () => ({ Ok: [] }));
  const writer = new DmAccountCrypto(authority, alice, { plan_dm_account_audience: plan } as unknown as _SERVICE, 'dm-1');
  const record = { purpose: 'message' as const, id: 'message-1', revision: 1n };
  const text = new TextEncoder().encode('sealed');
  await expect(writer.encrypt(record, text)).rejects.toThrow('trusted device');
  expect(plan).not.toHaveBeenCalled();
  devices.set(alice.toText(), { signer: {}, pilot: {} });
  await expect(writer.encrypt(record, text)).rejects.toThrow('Account encryption is unavailable');
  expect(plan).toHaveBeenCalledOnce();
});

it('publishes a single DM epoch, decrypts for an offline peer later and refuses a retired device', async () => {
  const recipients = [{ principal: alice, account: 'fixture-alice', generation: 1n }, { principal: bob, account: 'fixture-bob', generation: 1n }];
  const saved: Array<{ epoch: bigint; account: string; generation: bigint; ciphertext: Uint8Array }> = [];
  const publish = vi.fn(async (_id, _previous, wraps) => {
    saved.push(...wraps.map((wrap: { recipient: typeof recipients[0]; ciphertext: Uint8Array }) => ({
      epoch: 1n, account: wrap.recipient.account, generation: wrap.recipient.generation, ciphertext: wrap.ciphertext,
    })));
    return { Ok: saved[0] };
  });
  const attachDevice = (at: number) => {
    const row = recipients[at];
    const unlock = vi.fn(async () => keys[at]);
    devices.set(row.principal.toText(), { signer: {}, pilot: { refresh: async () => ({ account_id: row.account }), unlock, publicKey: async () => publicKey } });
    return unlock;
  };
  const writer = new DmAccountCrypto(authority, alice, {
    plan_dm_account_audience: vi.fn(async () => ({ Ok: [{ previous: 0n, current: [], recipients }] })),
    publish_dm_account_audience: publish,
  } as unknown as _SERVICE, 'dm-1');
  const aliceUnlock = attachDevice(0);
  const record = { purpose: 'message' as const, id: 'message-1', revision: 1n };
  const text = new TextEncoder().encode('sealed');
  const [first] = await Promise.all([writer.encrypt(record, text), writer.encrypt({ ...record, id: 'message-2' }, text)]);
  expect(dmAccountEpoch(first)).toBe(1n);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(aliceUnlock).toHaveBeenCalledTimes(1);

  const read = vi.fn(async () => ({ Ok: saved[1] }));
  const reader = new DmAccountCrypto(authority, bob, { read_dm_account_audience: read } as unknown as _SERVICE, 'dm-1');
  await expect(reader.decrypt({ ...record, author: alice }, first)).rejects.toThrow('trusted device');
  const bobUnlock = attachDevice(1);
  expect(new TextDecoder().decode(await reader.decrypt({ ...record, author: alice }, first))).toBe('sealed');
  await expect(reader.decrypt({ ...record, author: bob }, first)).rejects.toThrow();
  expect(read).toHaveBeenCalledWith('dm-1', 1n, ['message-1']);
  expect(bobUnlock).toHaveBeenCalledTimes(1);
  devices.delete(bob.toText());
  await expect(reader.decrypt({ ...record, author: alice }, first)).rejects.toThrow('trusted device');
});
