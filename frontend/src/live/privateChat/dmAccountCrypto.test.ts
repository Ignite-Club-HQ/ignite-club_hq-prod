import { webcrypto } from 'node:crypto';
import { Principal } from '@icp-sdk/core/principal';
import { DerivedPublicKey, VetKey } from '@icp-sdk/vetkeys';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createEncryptedAudience } from '../accountEncryptionContent';
import { DmAccountCrypto, dmAudienceRecord } from './dmAccountCrypto';
import { DmAccessError } from './encryptedDmContent';
import { DmSignInKeys } from './vetkeysDmRetrieval';

const devices = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../trustedEncryptionDevice', () => ({ getTrustedEncryptionDevice: (principal: string) => devices.get(principal) }));

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
// Synthetic test vectors using a fixed local BLS scalar.
const publicKey = DerivedPublicKey.deserialize(bytes('ad05ceb0be53d2624a796a7a033aec59d9463c18d672c451ec4f2e679daef882cab7d8dd88789065156a1340ca9d42650ef786ebdcda12e142a32f091307f2fedf52f6c36beb278b0007a03ad81bf9fee3710a04928e43e541d02c9be44722e8'));
const aliceKey = VetKey.deserialize(bytes('97bf50fb11354aa75fff9cef30428f68a95c4162c20bd481c0208d1c1cfa2da096c48f1efab4c2b9cb117fa7c50d67a7'));
const bobKey = VetKey.deserialize(bytes('8dde8d1dd5c9a90221f40c3331e19845fb08d485e913690d3d9aaddcc6bfc26f4640f93d7d55db627a15ad6007c4a57e'));
const historicalBobKey = VetKey.deserialize(bytes('86f3b60dc58343b07af5628d8afbe11d770712b7a5840b8955f32faaa485e0ccb053c7c1794e39e8530b5fb42a0800f5'));
const [alice, bob, authority] = [1, 2, 3].map(n => Principal.fromUint8Array(Uint8Array.of(n, 1)));
const record = { purpose: 'message' as const, id: 'message-1', revision: 1n };
const text = new TextEncoder().encode('sealed');
const signIn = (key: VetKey) => ({ publicKey: vi.fn(async () => publicKey), unlock: vi.fn(async () => key) });
type Service = ConstructorParameters<typeof DmAccountCrypto>[2];
const service = (mock: Partial<Service>) => mock as Service;

beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => { devices.clear(); vi.unstubAllGlobals(); });

it('fails closed without an audience and does not derive a key', async () => {
  const plan = vi.fn(async () => ({ Ok: [] as [] }));
  const keys = signIn(aliceKey);
  const writer = new DmAccountCrypto(authority, alice, service({ plan_dm_sign_in_audience: plan }), 'dm-1', keys);
  await expect(writer.encrypt(record, text)).rejects.toThrow('Account encryption is unavailable');
  expect(plan).toHaveBeenCalledOnce();
  expect(keys.unlock).not.toHaveBeenCalled();
});

it('publishes one epoch and decrypts for an offline peer on a fresh sign-in without any registered devices', async () => {
  const recipients = [alice, bob].map(principal => ({ principal, account: principal.toText(), generation: 1n }));
  type SavedWrap = Extract<Awaited<ReturnType<Service['publish_dm_sign_in_audience']>>, { Ok: unknown }>['Ok'];
  const saved: SavedWrap[] = [];
  const publish = vi.fn<Service['publish_dm_sign_in_audience']>(async (_id, _previous, wraps) => {
    for (const { recipient, ciphertext } of wraps) saved.push({ epoch: 1n, account: recipient.account, generation: recipient.generation, ciphertext });
    return { Ok: saved[0] };
  });
  const aliceSession = signIn(aliceKey);
  const writer = new DmAccountCrypto(authority, alice, service({
    plan_dm_sign_in_audience: async () => ({ Ok: [{ previous: 0n, current: [], recipients }] }),
    publish_dm_sign_in_audience: publish,
  }), 'dm-1', aliceSession);
  const [first] = await Promise.all([writer.encrypt(record, text), writer.encrypt({ ...record, id: 'message-2' }, text)]);
  expect(dmAudienceRecord(first)).toEqual({ version: 4, epoch: 1n });
  expect(publish).toHaveBeenCalledOnce();
  expect(aliceSession.unlock).toHaveBeenCalledOnce();

  const read = vi.fn(async () => ({ Ok: saved[1] }));
  const bobSession = signIn(bobKey);
  const reader = new DmAccountCrypto(authority, bob, service({ read_dm_sign_in_audience: read }), 'dm-1', bobSession);
  await expect(reader.decryptCached({ ...record, author: alice }, first)).resolves.toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(bobSession.unlock).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await reader.decrypt({ ...record, author: alice }, first))).toBe('sealed');
  expect(new TextDecoder().decode(await reader.decryptCached({ ...record, author: alice }, first))).toBe('sealed');
  await expect(reader.decrypt({ ...record, author: bob }, first)).rejects.toThrow();
  expect(read).toHaveBeenCalledExactlyOnceWith('dm-1', 1n, ['message-1']);
  expect(bobSession.unlock).toHaveBeenCalledOnce();
  reader.invalidate();
  await expect(reader.decryptCached({ ...record, author: alice }, first)).resolves.toBeUndefined();
  expect(bobSession.unlock).toHaveBeenCalledOnce();
});

it('preserves historical device protection without falling back to the sign-in key', async () => {
  const recipient = { account: 'fixture-bob', generation: 1n };
  const history = await createEncryptedAudience({ authority, kind: 'dm', id: 'dm-1', epoch: 1n }, [recipient], publicKey);
  const payload = await history.cipher.encrypt({ ...record, author: alice }, text);
  const frame = new Uint8Array(16 + payload.length);
  frame.set(new TextEncoder().encode('IG DMEv1'));
  new DataView(frame.buffer).setBigUint64(8, 1n);
  frame.set(payload, 16);
  const read = vi.fn(async () => ({ Ok: { epoch: 1n, ...history.sealed[0] } }));
  const bobSession = signIn(bobKey);
  const reader = new DmAccountCrypto(authority, bob, service({ read_dm_account_audience: read }), 'dm-1', bobSession);
  await expect(reader.decrypt({ ...record, author: alice }, frame)).rejects.toThrow('trusted device');
  const unlock = vi.fn(async () => historicalBobKey);
  devices.set(bob.toText(), { signer: {}, pilot: { refresh: async () => ({ account_id: recipient.account }), unlock } });
  expect(new TextDecoder().decode(await reader.decrypt({ ...record, author: alice }, frame))).toBe('sealed');
  expect(read).toHaveBeenCalledExactlyOnceWith('dm-1', 1n, ['message-1']);
  expect(unlock).toHaveBeenCalledOnce();
  expect(bobSession.unlock).not.toHaveBeenCalled();
  devices.clear();
  await expect(reader.decrypt({ ...record, author: alice }, frame)).rejects.toThrow('trusted device');
});

it('checks the history wrap before paying for an account unlock', async () => {
  type Reply = Awaited<ReturnType<Service['read_dm_sign_in_audience']>>;
  let finish!: (reply: Reply) => void;
  const wrap = new Promise<Reply>(resolve => { finish = resolve; });
  const keys = signIn(bobKey);
  const reader = new DmAccountCrypto(authority, bob, service({ read_dm_sign_in_audience: () => wrap }), 'dm-1', keys);
  const frame = new Uint8Array(44);
  frame.set(new TextEncoder().encode('IG DMEv2'));
  new DataView(frame.buffer).setBigUint64(8, 1n);
  const opened = reader.decrypt({ ...record, author: alice }, frame);
  expect(keys.unlock).not.toHaveBeenCalled();
  finish({ Err: 'Access denied' });
  await expect(opened).rejects.toBeInstanceOf(DmAccessError);
  expect(keys.unlock).not.toHaveBeenCalled();
});

it('deduplicates a paid sign-in request and rejects its late result after logout', async () => {
  const verification = vi.fn(async () => ({ Ok: publicKey.publicKeyBytes() }));
  let finish!: (value: { Ok: Uint8Array }) => void;
  const paid = vi.fn(() => new Promise<{ Ok: Uint8Array }>(resolve => { finish = resolve; }));
  const keys = new DmSignInKeys({ get_dm_sign_in_public_key: verification, get_dm_sign_in_vetkey: paid }, alice);
  const first = keys.unlock();
  expect(keys.unlock()).toBe(first);
  expect(paid).toHaveBeenCalledOnce();
  keys.close();
  finish({ Ok: new Uint8Array() });
  await expect(first).rejects.toThrow('session ended');
  expect(() => keys.unlock()).toThrow('session ended');
});


it('reuses a verified native key after a restart without a paid request', async () => {
  const paid = vi.fn(async () => ({ Err: 'Unexpected paid request' }));
  const verification = vi.fn(async () => ({ Ok: publicKey.publicKeyBytes() }));
  const save = vi.fn(async () => {});
  const read = vi.fn(async () => Uint8Array.from(aliceKey.serialize()));
  const keys = new DmSignInKeys({ get_dm_sign_in_public_key: verification, get_dm_sign_in_vetkey: paid }, alice, { read, save });
  const [key] = await Promise.all([keys.unlock(), keys.unlock()]);
  expect(Array.from(key.serialize())).toEqual(Array.from(aliceKey.serialize()));
  expect(read).toHaveBeenCalledOnce();
  expect(paid).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it('rejects the wrong principal’s restored key and takes the authenticated relay path', async () => {
  const paid = vi.fn(async () => ({ Err: 'Fixture relay refused' }));
  const read = vi.fn(async () => Uint8Array.from(bobKey.serialize()));
  const verification = vi.fn(async () => ({ Ok: publicKey.publicKeyBytes() }));
  const keys = new DmSignInKeys({ get_dm_sign_in_public_key: verification, get_dm_sign_in_vetkey: paid }, alice, { read, save: vi.fn() });
  await expect(keys.unlock()).rejects.toThrow('DM key retrieval rejected');
  expect(paid).toHaveBeenCalledOnce();
});
