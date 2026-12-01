import { beforeAll, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { Principal } from '@icp-sdk/core/principal';
import { DevEncryptedChat, type DeliveredCiphertext, type DevCiphertextTransport } from './devEncryptedChat';
import { EncryptedScreenSession } from './screenSession';
import { PrivateChatError, scopeKey, type PrivateChatScope } from './scope';
import type { StateStore, SealedState } from './sealedState';
import type { MlsWorkerPort } from './workerProtocol';
import { withEncryptedSendLogout } from './sendLogout';

beforeAll(() => vi.stubGlobal('crypto', webcrypto));

// Orchestration fixture, NOT cryptographic or authenticated service acceptance.
async function fixture() {
  const owners = [1, 2].map(n => Principal.fromUint8Array(new Uint8Array([n, 8, 9, 2])).toText());
  const scopes: PrivateChatScope[] = owners.map((principal, i) => ({ environment: 'opencloud-dev',
    host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net', identityCanister: 'h5lly-yyaaa-aaac5-aadqq-cai',
    messagingCanister: 'gzgek-byaaa-aaac5-aadwq-cai', principal, deviceId: `device-${i}`, conversationId: 'screen-dm' }));
  const records: DeliveredCiphertext[] = [];
  let denied = false; let lostReply = false; let refuseSave = false;
  const sends = vi.fn();
  const workers = (): MlsWorkerPort => ({
    async request(op) {
      // Reversible fixture only. Separate Chromium checks use actual OpenMLS.
      if (op.kind === 'encrypt') return new Uint8Array([...new Uint8Array(16), ...op.plaintext.map(byte => byte ^ 0xaa)]);
      if (op.kind === 'decrypt') return op.envelope.ciphertext.slice(16).map(byte => byte ^ 0xaa);
      return new Uint8Array([1, 2, 3]);
    }, dispose() {},
  });
  const chats = await Promise.all(scopes.map(async scope => {
    let record: SealedState | undefined;
    const store: StateStore = {
      async read() { return record; },
      async compareAndSwap(bound, previous, next, signal) {
        if (signal.aborted) throw new PrivateChatError('session');
        if (refuseSave) throw new PrivateChatError('storage');
        if (bound !== scopeKey(scope) || (record?.revision ?? null) !== previous) throw new PrivateChatError('conflict');
        record = structuredClone(next);
      },
    };
    const transport: DevCiphertextTransport = {
      async authorize() {
        if (denied) throw new PrivateChatError('session');
        return { scope: scopeKey(scope), epoch: '1', roster: { revision: '1', members: scopes.map((s, i) => ({
          principal: s.principal, deviceId: s.deviceId, signingKey: Array(32).fill(i + 1),
        })) } };
      },
      async send(envelope) {
        sends(envelope);
        const receipt = { envelope: structuredClone(envelope), sequence: String(records.length + 1), sentAtMs: Date.now() };
        records.push(receipt);
        if (lostReply) { lostReply = false; throw new Error('Fixture lost reply'); }
        return receipt;
      },
      async readExact(id) { return records.find(row => row.envelope.header.messageId === id); },
      async readPage(after, limit) {
        return { records: records.filter(row => BigInt(row.sequence) > BigInt(after)).slice(0, limit) };
      },
    };
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const chat = new DevEncryptedChat(scope, key, store, transport, workers);
    await chat.initialize(new Uint8Array([1, 2, 3]));
    return chat;
  }));
  const screens = chats.map((chat, i) => new EncryptedScreenSession(scopes[i], chat));
  return { scopes, chats, screens, records, sends,
    deny: () => { denied = true; }, loseReply: () => { lostReply = true; }, refuseSave: () => { refuseSave = true; } };
}

describe('held encrypted screen connection', () => {
  it('finishes a delayed encrypted send before logout closes workers, and the peer reads it once', async () => {
    const f = await fixture(); const [a, b] = f.screens;
    await Promise.all([a.refresh(), b.refresh()]);
    let release: () => void = () => undefined;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const original = f.chats[0].send.bind(f.chats[0]);
    vi.spyOn(f.chats[0], 'send').mockImplementation(async (...args) => { await wait; return original(...args); });
    const send = a.send('Sent before signing out');
    const close = vi.fn(async () => { a.close(); });
    const logout = withEncryptedSendLogout(f.scopes[0].principal, close);
    expect(close).not.toHaveBeenCalled(); expect(a.getSnapshot().phase).toBe('sending');
    release(); expect(await send).toBe(true); await logout;
    expect(a.getSnapshot().phase).toBe('closed');
    await b.refresh();
    expect(b.getSnapshot().messages).toHaveLength(1);
    expect(b.getSnapshot().messages[0]).toMatchObject({ body: 'Sent before signing out', delivery: 'confirmed' });
    expect(f.sends).toHaveBeenCalledTimes(1); b.close();
  });

  it('reveals freshly authorized sealed history before a slow ciphertext page completes', async () => {
    const f = await fixture(); const [a] = f.screens;
    await a.refresh(); await a.send('Saved securely on this device');
    let release: () => void = () => {};
    const wait = new Promise<void>(resolve => { release = resolve; });
    const original = f.chats[0].sync.bind(f.chats[0]);
    vi.spyOn(f.chats[0], 'sync').mockImplementation(async () => { await wait; return original(); });
    const refresh = a.refresh();
    await vi.waitFor(() => expect(a.getSnapshot()).toMatchObject({ phase: 'loading', messages: [{ body: 'Saved securely on this device' }] }));
    const queued = a.send('Waits for synchronization');
    release(); await refresh; expect(await queued).toBe(true); expect(a.getSnapshot().phase).toBe('ready');
    f.screens.forEach(screen => screen.close());
  });

  it('loads saved history without starting a crypto worker or reading a delivery page', async () => {
    const f = await fixture(); const [a] = f.screens;
    await a.refresh(); await a.send('Previously read');
    const page = vi.spyOn(f.chats[0], 'sync');
    await a.loadSavedHistory(); expect(page).not.toHaveBeenCalled();
    expect(a.getSnapshot().messages[0].body).toBe('Previously read');
    f.deny(); await expect(a.loadSavedHistory()).rejects.toThrow();
    expect(a.getSnapshot().messages).toEqual([]); f.screens.forEach(screen => screen.close());
  });

  it('does not lose an incoming poke while another refresh is running', async () => {
    const f = await fixture(); const [a, b] = f.screens;
    await Promise.all([a.refresh(), b.refresh()]);
    const original = f.chats[0].sync.bind(f.chats[0]);
    let unblock: () => void = () => {};
    const wait = new Promise<void>(resolve => { unblock = resolve; });
    const sync = vi.spyOn(f.chats[0], 'sync').mockImplementationOnce(async () => {
      const count = await original(); await wait; return count;
    });
    const first = a.refresh(); await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    await b.send('Arrived while reading'); await a.refresh(); unblock(); await first;
    await vi.waitFor(() => expect(a.getSnapshot().messages[0]?.body).toBe('Arrived while reading'));
    expect(sync).toHaveBeenCalledTimes(2); f.screens.forEach(screen => screen.close());
  });
  it('displays exact messages in both account views only after ciphertext delivery and sealed saves', async () => {
    const f = await fixture(); const [a, b] = f.screens;
    await Promise.all([a.refresh(), b.refresh()]);
    expect(await a.send('Hello from account A ⚽')).toBe(true);
    await b.refresh();
    expect(b.getSnapshot().messages[0]).toMatchObject({ author: f.scopes[0].principal, body: 'Hello from account A ⚽', delivery: 'confirmed' });
    expect(await b.send('Reply from account B')).toBe(true);
    await a.refresh();
    expect(a.getSnapshot().messages.map(row => row.body)).toEqual(['Hello from account A ⚽', 'Reply from account B']);
    expect(b.getSnapshot().messages.map(row => row.body)).toEqual(['Hello from account A ⚽', 'Reply from account B']);
    expect(Object.keys(f.records[0].envelope).sort()).toEqual(['ciphertext', 'header']);
    expect(new TextDecoder().decode(f.records[0].envelope.ciphertext)).not.toContain('Hello from account A');
    f.screens.forEach(screen => screen.close());
  });

  it('refuses a coordinator belonging to another account or conversation', async () => {
    const f = await fixture();
    expect(() => new EncryptedScreenSession(f.scopes[1], f.chats[0])).toThrow(PrivateChatError);
    expect(() => new EncryptedScreenSession({ ...f.scopes[0], conversationId: 'foreign-dm' }, f.chats[0])).toThrow(PrivateChatError);
    f.screens.forEach(screen => screen.close());
  });

  it('clears visible plaintext on denied reads and never silently falls back', async () => {
    const f = await fixture(); const [a] = f.screens;
    await a.refresh(); await a.send('Previously authorized'); f.deny();
    await a.refresh();
    expect(a.getSnapshot().phase).toBe('error'); expect(a.getSnapshot().messages).toEqual([]);
    expect(await a.send('Must not send')).toBe(false); expect(f.sends).toHaveBeenCalledTimes(1);
    f.screens.forEach(screen => screen.close());
  });

  it('reconciles a lost send reply by exact ciphertext without a second send', async () => {
    const f = await fixture(); const [a, b] = f.screens;
    await a.refresh(); f.loseReply();
    expect(await a.send('Unknown until readback')).toBe(false);
    expect(a.getSnapshot().phase).toBe('error'); expect(await a.send('No replay')).toBe(false);
    expect((await f.chats[0].view())[0].delivery).toBe('unconfirmed');
    await a.refresh(); await b.refresh();
    expect(a.getSnapshot().phase).toBe('ready');
    expect(a.getSnapshot().confirmedSendId).toBe(f.records[0].envelope.header.messageId);
    expect(b.getSnapshot().messages[0].body).toBe('Unknown until readback');
    expect(f.sends).toHaveBeenCalledTimes(1);
    f.screens.forEach(screen => screen.close());
  });

  it('blocks confirmed rendering and transmission after a secure-save failure', async () => {
    const f = await fixture(); const [a] = f.screens;
    await a.refresh(); f.refuseSave();
    expect(await a.send('Must be retained as a draft')).toBe(false);
    expect(a.getSnapshot().messages).toEqual([]); expect(a.getSnapshot().phase).toBe('error');
    expect(f.sends).not.toHaveBeenCalled(); f.screens.forEach(screen => screen.close());
  });

  it('retains unconfirmed status and blocks sending if exact readback finds no record', async () => {
    const f = await fixture(); const [a] = f.screens;
    await a.refresh(); f.loseReply(); await a.send('Not found'); f.records.length = 0;
    await a.refresh();
    expect(a.getSnapshot().error).toBeUndefined();
    expect(a.getSnapshot()).toMatchObject({ phase: 'unconfirmed' });
    expect(a.getSnapshot().messages[0].delivery).toBe('unconfirmed');
    expect(await a.send('Cannot replay')).toBe(false); expect(f.sends).toHaveBeenCalledTimes(1);
    f.screens.forEach(screen => screen.close());
  });

  it('closing during a read prevents late plaintext from appearing', async () => {
    const f = await fixture(); const [a] = f.screens;
    const refresh = a.refresh(); a.close(); await refresh;
    expect(a.getSnapshot()).toEqual({ phase: 'closed', messages: [] });
    await expect(a.refresh()).rejects.toMatchObject({ stage: 'session' });
    f.screens.forEach(screen => screen.close());
  });

  it('enforces 16384 UTF-8 bytes, refuses empty drafts and overlapping sends', async () => {
    const f = await fixture(); const [a] = f.screens;
    await a.refresh();
    expect(await a.send('   ')).toBe(false); expect(await a.send('⚽'.repeat(5462))).toBe(false);
    const first = a.send('a'.repeat(16384));
    expect(await a.send('Second concurrent send')).toBe(false); expect(await first).toBe(true);
    expect(f.sends).toHaveBeenCalledTimes(1); f.screens.forEach(screen => screen.close());
  });
});