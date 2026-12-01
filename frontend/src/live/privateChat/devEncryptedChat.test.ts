import { beforeAll, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { Principal } from '@icp-sdk/core/principal';
import { DevEncryptedChat, type CurrentPrivateChat, type DevCiphertextTransport, type CiphertextReceipt } from './devEncryptedChat';
import { conversationKey, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';
import { openState, type SealedState, type StateStore } from './sealedState';
import { readPayload } from './mlsPayload';
import type { MlsCiphertext, MlsWorkerOperation, MlsWorkerPort } from './workerProtocol';

beforeAll(() => vi.stubGlobal('crypto', webcrypto));
const principal = Principal.fromUint8Array(new Uint8Array([7, 8, 9, 2])).toText();
const other = Principal.fromUint8Array(new Uint8Array([9, 8, 7, 2])).toText();
const scope: PrivateChatScope = { environment: 'opencloud-dev', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
  identityCanister: 'h5lly-yyaaa-aaac5-aadqq-cai', messagingCanister: 'gzgek-byaaa-aaac5-aadwq-cai',
  principal, deviceId: 'device-a', conversationId: 'dm-worker' };

class Store implements StateStore {
  record?: SealedState;
  fail = false;
  unknown = false;
  async read() { return this.record; }
  async compareAndSwap(bound: string, previous: string | null, next: SealedState, signal: AbortSignal) {
    if (signal.aborted) throw new PrivateChatError('session');
    if (this.fail) throw new PrivateChatError('storage');
    if ((this.record?.revision ?? null) !== previous || next.scope !== bound) throw new PrivateChatError('conflict');
    this.record = structuredClone(next);
    if (this.unknown) { this.unknown = false; throw new PrivateChatError('storage'); }
  }
}

// This mock tests orchestration ONLY. Real OpenMLS/WASM tests are separate.
async function fixture() {
  const store = new Store();
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const current: CurrentPrivateChat = { scope: scopeKey(scope), epoch: '1', roster: { revision: '9007199254740993', members: [
    { principal, deviceId: 'device-a', signingKey: Array(32).fill(1) },
    { principal: other, deviceId: 'device-b', signingKey: Array(32).fill(2) },
  ] } };
  const calls: MlsWorkerOperation[] = [];
  const disposed = vi.fn();
  let failDecrypt = false;
  const workers = (): MlsWorkerPort => ({
    async request(op) {
      calls.push(structuredClone(op));
      if (op.kind === 'encrypt') return new Uint8Array(32).fill(99);
      if (op.kind === 'decrypt') {
        if (failDecrypt) throw new Error('test authentication refusal');
        return new TextEncoder().encode('Received private message ⚽');
      }
      return new Uint8Array([3, 4, 5]);
    },
    dispose: disposed,
  });
  const rows = new Map<string, CiphertextReceipt>();
  const transport: DevCiphertextTransport = {
    authorize: vi.fn(async () => structuredClone(current)),
    send: vi.fn(async envelope => {
      const receipt = { envelope: structuredClone(envelope), sequence: '1' };
      rows.set(envelope.header.messageId, receipt); return receipt;
    }),
    readExact: vi.fn(async id => rows.get(id)),
  };
  const chat = new DevEncryptedChat(scope, key, store, transport, workers);
  await chat.initialize(new Uint8Array([1, 2, 3]));
  const saved = async () => {
    if (!store.record) throw new Error('No sealed state');
    const bytes = await openState(scope, store.record.revision, key, store.record);
    try { return readPayload(bytes); } finally { bytes.fill(0); }
  };
  const envelope: MlsCiphertext = { header: { conversation: conversationKey(scope), revision: current.roster.revision,
    epoch: '1', senderPrincipal: other, senderDeviceId: 'device-b', messageId: 'received-1' }, ciphertext: new Uint8Array(32).fill(88) };
  return { store, key, current, calls, disposed, transport, chat, saved, rows, envelope, failDecrypt: () => { failDecrypt = true; } };
}

describe('held DEV worker-to-ciphertext delivery coordinator', () => {
  it('decrypts a sibling-device receipt rather than treating it as this device outbox echo', async () => {
    const f = await fixture();
    Object.assign(f.current, { roster: { ...f.current.roster, members: [...f.current.roster.members, { principal, deviceId: 'ios-a', signingKey: Array(32).fill(3) }] } });
    const envelope = { ...f.envelope, header: { ...f.envelope.header, senderPrincipal: principal, senderDeviceId: 'ios-a' } };
    f.transport.readPage = async () => ({ records: [{ envelope, sequence: '1', sentAtMs: 123 }] });
    expect(await f.chat.sync()).toBe(1);
    expect(f.calls.filter(op => op.kind === 'decrypt')).toHaveLength(1);
    expect((await f.saved()).outbox).toHaveLength(0);
    expect((await f.saved()).history[0].author).toBe(principal);
  });
  it('reads ciphertext pages and persists the cursor with decrypted history, without replay on refresh', async () => {
    const f = await fixture();
    f.transport.readPage = vi.fn(async after => ({ records: after === '0' ? [{ envelope: f.envelope, sequence: '1', sentAtMs: 123 }] : [] }));
    expect(await f.chat.sync()).toBe(1);
    expect((await f.saved()).deliverySequence).toBe('1');
    expect((await f.chat.history())[0].body).toBe('Received private message ⚽');
    expect(await f.chat.sync()).toBe(0);
    expect(f.calls.filter(op => op.kind === 'decrypt')).toHaveLength(1);
    expect(f.transport.readPage).toHaveBeenLastCalledWith('1', 32, expect.any(AbortSignal));
  });

  it('failed receiver persistence keeps the delivery cursor and permits genuine retry', async () => {
    const f = await fixture();
    f.transport.readPage = async () => ({ records: [{ envelope: f.envelope, sequence: '1', sentAtMs: 123 }] });
    f.store.fail = true;
    await expect(f.chat.sync()).rejects.toMatchObject({ stage: 'storage' });
    expect((await f.saved()).deliverySequence).toBeUndefined();
    expect((await f.saved()).history).toHaveLength(0);
    f.store.fail = false;
    expect(await f.chat.sync()).toBe(1);
    expect((await f.saved()).deliverySequence).toBe('1');
  });

  it('an own ciphertext echo advances delivery without decrypting or encrypting again', async () => {
    const f = await fixture();
    await f.chat.send('Saved sender text', 'own-message', 123);
    const receipt = f.rows.get('own-message');
    if (!receipt) throw new Error('Missing ciphertext receipt');
    f.transport.readPage = async () => ({ records: [{ ...receipt, sentAtMs: 123 }] });
    const calls = f.calls.length;
    expect(await f.chat.sync()).toBe(1);
    expect(f.calls).toHaveLength(calls);
    expect((await f.saved()).history).toHaveLength(1);
    expect((await f.saved()).deliverySequence).toBe('1');
  });

  it('a modified own echo never advances the delivery cursor', async () => {
    const f = await fixture();
    await f.chat.send('Saved sender text', 'own-message', 123);
    const receipt = f.rows.get('own-message');
    if (!receipt) throw new Error('Missing ciphertext receipt');
    const changed = structuredClone(receipt); changed.envelope.ciphertext[0] ^= 1;
    f.transport.readPage = async () => ({ records: [{ ...changed, sentAtMs: 123 }] });
    await expect(f.chat.sync()).rejects.toMatchObject({ stage: 'delivery' });
    expect((await f.saved()).deliverySequence).toBeUndefined();
  });

  it('a delivery sequence gap never skips a message or changes secure storage', async () => {
    const f = await fixture();
    f.transport.readPage = async () => ({ records: [{ envelope: f.envelope, sequence: '2', sentAtMs: 123 }] });
    await expect(f.chat.sync()).rejects.toMatchObject({ stage: 'scope' });
    expect((await f.saved()).deliverySequence).toBeUndefined();
    expect(f.calls).toHaveLength(0);
  });

  it('revocation during a page read blocks decryption and cursor advancement', async () => {
    const f = await fixture();
    f.transport.readPage = async () => {
      f.transport.authorize = async () => { throw new PrivateChatError('session'); };
      return { records: [{ envelope: f.envelope, sequence: '1', sentAtMs: 123 }] };
    };
    await expect(f.chat.sync()).rejects.toMatchObject({ stage: 'session' });
    expect((await f.saved()).history).toHaveLength(0);
    expect((await f.saved()).deliverySequence).toBeUndefined();
  });

  it('a failed ciphertext page read is not treated as an empty inbox', async () => {
    const f = await fixture();
    f.transport.readPage = async () => { throw new PrivateChatError('delivery'); };
    await expect(f.chat.sync()).rejects.toMatchObject({ stage: 'delivery' });
    expect((await f.saved()).deliverySequence).toBeUndefined();
  });

  it('uses a common wire scope across two devices and separate sealed storage scopes', () => {
    const peer = { ...scope, principal: other, deviceId: 'device-b' };
    expect(conversationKey(scope)).toBe(conversationKey(peer));
    expect(scopeKey(scope)).not.toBe(scopeKey(peer));
    expect(conversationKey(scope)).not.toBe(conversationKey({ ...peer, conversationId: 'other-dm' }));
  });

  it('persists encrypted state and exact outbox before transmitting ciphertext only', async () => {
    const f = await fixture();
    const originalSend = f.transport.send;
    const observed: { status: string; storedBytes: number[]; sentBytes: number[]; fields: string[]; serialized: string }[] = [];
    f.transport.send = vi.fn(async (envelope, signal) => {
      const stored = await f.saved();
      observed.push({ status: stored.outbox[0].status, storedBytes: Array.from(stored.outbox[0].envelope.ciphertext),
        sentBytes: Array.from(envelope.ciphertext), fields: Object.keys(envelope).sort(), serialized: JSON.stringify(envelope) });
      return originalSend(envelope, signal);
    });
    await f.chat.send('Private sent text', 'sent-1', 123);
    expect(observed).toHaveLength(1);
    expect(observed[0].status).toBe('pending');
    expect(observed[0].storedBytes).toEqual(observed[0].sentBytes);
    expect(observed[0].fields).toEqual(['ciphertext', 'header']);
    expect(observed[0].serialized).not.toContain('Private sent text');
    const saved = await f.saved();
    expect(saved.outbox[0].status).toBe('acknowledged');
    expect((await f.chat.history())[0].body).toBe('Private sent text');
    expect(f.calls.filter(call => call.kind === 'encrypt')).toHaveLength(1);
    expect(f.disposed).toHaveBeenCalledTimes(1);
    const sealedBytes = f.store.record?.ciphertext;
    expect(sealedBytes).toBeDefined();
    expect(new TextDecoder().decode(sealedBytes)).not.toContain('Private sent text');
  });

  it('failed secure storage never calls the transport or advances the acknowledged ratchet', async () => {
    const f = await fixture(); f.store.fail = true;
    await expect(f.chat.send('text', 'sent-1', 123)).rejects.toThrow();
    expect(f.transport.send).not.toHaveBeenCalled();
    expect(f.store.record?.revision).toBe('0');
    expect(f.disposed).toHaveBeenCalledTimes(1);
  });

  it('unknown local commit outcomes retain exact pending bytes and never transmit automatically', async () => {
    const f = await fixture(); f.store.unknown = true;
    await expect(f.chat.send('text', 'sent-1', 123)).rejects.toThrow();
    expect(f.transport.send).not.toHaveBeenCalled();
    expect((await f.saved()).outbox[0].status).toBe('pending');
    await expect(f.chat.send('next', 'sent-2', 124)).rejects.toThrow(PrivateChatError);
    expect(f.calls.filter(call => call.kind === 'encrypt')).toHaveLength(1);
    expect(await f.chat.reconcile('sent-1')).toBe(false);
    expect(f.transport.send).not.toHaveBeenCalled();
  });

  it('lost delivery replies reconcile by reading exact ciphertext without a second encryption/send', async () => {
    const f = await fixture(); const send = f.transport.send;
    f.transport.send = vi.fn(async (envelope, signal) => { await send(envelope, signal); throw new Error('reply lost'); });
    await expect(f.chat.send('text', 'sent-1', 123)).rejects.toThrow(PrivateChatError);
    expect((await f.saved()).outbox[0].status).toBe('pending');
    expect(await f.chat.reconcile('sent-1')).toBe(true);
    expect((await f.saved()).outbox[0].status).toBe('acknowledged');
    expect(f.calls.filter(call => call.kind === 'encrypt')).toHaveLength(1);
    expect(f.transport.send).toHaveBeenCalledTimes(1);
  });

  it('a mismatched receipt never acknowledges the pending message', async () => {
    const f = await fixture();
    f.transport.send = vi.fn(async envelope => ({ envelope: { ...envelope, ciphertext: new Uint8Array(32).fill(0) }, sequence: '1' }));
    await expect(f.chat.send('text', 'sent-1', 123)).rejects.toThrow();
    expect((await f.saved()).outbox[0].status).toBe('pending');
  });

  it('equivalent receipt header ordering does not force a resend or lose acknowledgement', async () => {
    const f = await fixture();
    f.transport.send = vi.fn(async envelope => ({ envelope: { ciphertext: envelope.ciphertext, header: {
      messageId: envelope.header.messageId, senderDeviceId: envelope.header.senderDeviceId,
      senderPrincipal: envelope.header.senderPrincipal, epoch: envelope.header.epoch,
      revision: envelope.header.revision, conversation: envelope.header.conversation,
    } }, sequence: '1' }));
    await f.chat.send('text', 'sent-1', 123);
    expect((await f.saved()).outbox[0].status).toBe('acknowledged');
    expect(f.transport.send).toHaveBeenCalledTimes(1);
  });

  it('decrypts into sealed history and reveals text only after persistence and fresh authorization', async () => {
    const f = await fixture();
    await f.chat.receive(f.envelope, 456);
    expect((await f.chat.history())[0]).toEqual({ id: 'received-1', author: other, sentAtMs: 456, body: 'Received private message ⚽' });
    expect(f.transport.send).not.toHaveBeenCalled();
    expect(f.calls.filter(call => call.kind === 'decrypt')).toHaveLength(1);
    expect(f.store.record?.revision).toBe('1');
  });

  it('tamper/authentication failure discards the worker and preserves the previous receive state', async () => {
    const f = await fixture(); f.failDecrypt();
    await expect(f.chat.receive(f.envelope, 456)).rejects.toThrow();
    expect(f.store.record?.revision).toBe('0');
    expect((await f.chat.history())).toEqual([]);
    expect(f.disposed).toHaveBeenCalledTimes(1);
  });

  it('receive persistence failure reveals no new message', async () => {
    const f = await fixture(); f.store.fail = true;
    await expect(f.chat.receive(f.envelope, 456)).rejects.toThrow();
    expect(await f.chat.history()).toEqual([]);
    expect(f.store.record?.revision).toBe('0');
  });

  it('duplicate message IDs never mutate the receive ratchet twice', async () => {
    const f = await fixture();
    await f.chat.receive(f.envelope, 456);
    await expect(f.chat.receive(f.envelope, 456)).rejects.toThrow();
    expect(f.calls.filter(call => call.kind === 'decrypt')).toHaveLength(1);
    expect(f.store.record?.revision).toBe('1');
  });

  it('rejects foreign conversation, stale epoch and stale membership before decryption', async () => {
    const f = await fixture();
    for (const patch of [{ conversation: 'foreign-dm' }, { epoch: '0' }, { revision: '9007199254740992' }]) {
      await expect(f.chat.receive({ ...f.envelope, header: { ...f.envelope.header, ...patch } }, 123)).rejects.toThrow();
    }
    expect(f.calls).toHaveLength(0);
  });

  it('current server refusal prevents sending and cached history reads', async () => {
    const f = await fixture();
    f.transport.authorize = vi.fn(async () => { throw new Error('account admission refused'); });
    await expect(f.chat.send('text', 'sent-1', 123)).rejects.toThrow();
    await expect(f.chat.history()).rejects.toThrow();
    expect(f.calls).toHaveLength(0);
    expect(f.transport.send).not.toHaveBeenCalled();
  });

  it('membership loss after encryption discards the candidate before saving or transmitting', async () => {
    const f = await fixture(); let n = 0;
    f.transport.authorize = vi.fn(async () => {
      if (++n === 3) throw new Error('revoked');
      return structuredClone(f.current);
    });
    await expect(f.chat.send('text', 'sent-1', 123)).rejects.toThrow();
    expect(f.store.record?.revision).toBe('0');
    expect(f.transport.send).not.toHaveBeenCalled();
    expect(f.disposed).toHaveBeenCalledTimes(1);
  });

  it('closing for an account change prevents all subsequent decryption and delivery', async () => {
    const f = await fixture(); f.chat.close();
    await expect(f.chat.send('text', 'sent-1', 123)).rejects.toThrow();
    await expect(f.chat.receive(f.envelope, 456)).rejects.toThrow();
    await expect(f.chat.history()).rejects.toThrow();
    expect(f.transport.send).not.toHaveBeenCalled();
    expect(f.calls).toHaveLength(0);
  });

  it('delete for me prunes old sealed history and retains genuinely later messages', async () => {
    const f = await fixture();
    await f.chat.send('old', 'sent-old', 123);
    await f.chat.pruneHistory(200);
    expect(await f.chat.history()).toEqual([]);
    await f.chat.send('new', 'sent-new', 201);
    expect((await f.chat.history()).map(m => m.body)).toEqual(['new']);
  });

  it('serialized rapid sends each use a fresh committed snapshot and one exact ciphertext', async () => {
    const f = await fixture();
    await Promise.all([f.chat.send('first', 'sent-1', 123), f.chat.send('second', 'sent-2', 124)]);
    expect((await f.chat.history()).map(m => m.body)).toEqual(['first', 'second']);
    expect(f.calls.filter(call => call.kind === 'encrypt')).toHaveLength(2);
    expect(f.transport.send).toHaveBeenCalledTimes(2);
    expect(f.store.record?.revision).toBe('4');
  });
});