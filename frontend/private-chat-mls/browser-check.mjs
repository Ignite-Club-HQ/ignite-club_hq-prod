import init, { DevMlsDevice } from './private-chat-mls/pkg/ignite_dev_private_chat_mls.js';
import { Principal, DevEncryptedChat, IndexedDbStateStore, BrowserMlsWorker, scopeKey, openState } from './verification.js';

const encode = v => new TextEncoder().encode(JSON.stringify(v));
const assert = (ok, label) => { if (!ok) throw new Error(label); };
const rejected = async (work, label) => { let refused = false; try { await work(); } catch { refused = true; } assert(refused, label); };

export async function verify() {
  const tests = [];
  await init();
  const base = { environment: 'opencloud-dev', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
    identityCanister: 'h5lly-yyaaa-aaac5-aadqq-cai', messagingCanister: 'gzgek-byaaa-aaac5-aadwq-cai', conversationId: 'offline-worker-dm' };
  // Canonical test principals, never sign in or call a live service.
  const aScope = { ...base, principal: Principal.fromUint8Array(new Uint8Array([1, 2, 3, 2])).toText(), deviceId: 'device-a' };
  const bScope = { ...base, principal: Principal.fromUint8Array(new Uint8Array([4, 5, 6, 2])).toText(), deviceId: 'device-b' };
  const a = new DevMlsDevice(encode(aScope));
  const b = new DevMlsDevice(encode(bScope));
  const roster = { revision: '9007199254740993', members: [
    { principal: aScope.principal, deviceId: aScope.deviceId, signingKey: Array.from(a.signing_public_key()) },
    { principal: bScope.principal, deviceId: bScope.deviceId, signingKey: Array.from(b.signing_public_key()) },
  ] };
  a.create_group();
  const welcome = a.add_member(b.key_package(), encode(roster.members[1]));
  b.join(welcome, encode(roster));
  const aState = a.snapshot(); const bState = b.snapshot();
  a.free(); b.free();
  const store = await IndexedDbStateStore.open();
  const keys = await Promise.all([0, 1].map(() => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])));
  const rows = new Map(); let sendCount = 0; let loseReply = false;
  const transport = scope => ({
    authorize: async () => ({ scope: scopeKey(scope), epoch: '1', roster: structuredClone(roster) }),
    send: async envelope => {
      assert(Object.keys(envelope).sort().join(',') === 'ciphertext,header', 'transport contains only ciphertext and routing');
      const record = await store.read(scopeKey(scope));
      assert(record && record.ciphertext instanceof Uint8Array, 'encrypted state committed before send');
      const receipt = { envelope: structuredClone(envelope), sequence: String(++sendCount) };
      rows.set(envelope.header.messageId, receipt);
      if (loseReply) { loseReply = false; throw new Error('offline lost reply'); }
      return receipt;
    },
    readExact: async messageId => structuredClone(rows.get(messageId)),
  });
  let aChat = new DevEncryptedChat(aScope, keys[0], store, transport(aScope), () => new BrowserMlsWorker());
  const bChat = new DevEncryptedChat(bScope, keys[1], store, transport(bScope), () => new BrowserMlsWorker());
  try {
    await aChat.initialize(aState); await bChat.initialize(bState);
    aState.fill(0); bState.fill(0);
    const times = [];
    for (let n = 0; n < 10; n++) {
      const [sender, receiver] = n % 2 ? [bChat, aChat] : [aChat, bChat];
      const body = `Offline worker private text ${n} ⚽`;
      const start = performance.now();
      await sender.send(body, `msg-${n}`, 1000 + n);
      const wire = rows.get(`msg-${n}`).envelope;
      assert(!new TextDecoder().decode(wire.ciphertext).includes(body), 'wire does not contain plaintext');
      await receiver.receive(wire, 1000 + n);
      assert((await receiver.history()).at(-1).body === body, 'receiver reads exact text after sealed commit');
      times.push(performance.now() - start);
    }
    tests.push('10 bidirectional messages through real WASM workers, ciphertext-only relay fixture and sealed IndexedDB');
    const before = (await store.read(scopeKey(bScope))).revision;
    await rejected(() => bChat.receive(rows.get('msg-8').envelope, 1008), 'replay rejected');
    assert((await store.read(scopeKey(bScope))).revision === before, 'replay leaves state intact');
    tests.push('replay rejected without advancing persisted receiver state');

    await aChat.send('Tamper test text', 'tamper-message', 1100);
    const genuine = rows.get('tamper-message').envelope;
    const altered = structuredClone(genuine); altered.ciphertext[altered.ciphertext.length - 1] ^= 1;
    const revision = (await store.read(scopeKey(bScope))).revision;
    await rejected(() => bChat.receive(altered, 1100), 'tamper rejected');
    assert((await store.read(scopeKey(bScope))).revision === revision, 'tamper leaves state intact');
    await bChat.receive(genuine, 1100);
    assert((await bChat.history()).at(-1).body === 'Tamper test text', 'genuine message works after failed candidate disposal');
    tests.push('tampered worker candidate discarded and genuine ciphertext decrypted on retry');

    loseReply = true;
    await rejected(() => aChat.send('Unknown delivery', 'unknown-message', 1200), 'lost reply reported');
    const sends = sendCount;
    await rejected(() => aChat.send('No automatic replay', 'blocked-message', 1201), 'pending outbox blocks next encryption');
    assert(await aChat.reconcile('unknown-message'), 'exact ciphertext readback acknowledges pending message');
    assert(sendCount === sends, 'reconciliation did not resend');
    await bChat.receive(rows.get('unknown-message').envelope, 1200);
    tests.push('lost reply reconciled by exact ciphertext readback with no retransmission');

    const old = aChat; old.close();
    await rejected(() => old.history(), 'closed account session refuses history');
    aChat = new DevEncryptedChat(aScope, keys[0], store, transport(aScope), () => new BrowserMlsWorker());
    await bChat.send('Restored state receives next message', 'restore-message', 1300);
    await aChat.receive(rows.get('restore-message').envelope, 1300);
    assert((await aChat.history()).at(-1).body === 'Restored state receives next message', 'restored acknowledged ratchet receives');
    tests.push('closed session refused and encrypted acknowledged state restored for next message');

    const stored = await store.read(scopeKey(aScope));
    await rejected(() => openState(bScope, stored.revision, keys[1], stored), 'other device cannot unlock local state');
    assert(!new TextDecoder().decode(stored.ciphertext).includes('Offline worker private text'), 'persisted record contains no readable text');
    tests.push('sealed history cannot be opened by the other participant device key');
    return { passed: tests.length, tests, offlineOnly: true, authenticatedDevAcceptance: false,
      roundtripMaxMs: Math.max(...times), sends: sendCount };
  } finally { aChat.close(); bChat.close(); store.close(); }
}