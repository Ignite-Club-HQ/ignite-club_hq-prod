import init, { DevMlsDevice } from './private-chat-mls/pkg/ignite_dev_private_chat_mls.js';
import { conversationKey, Principal, DevEncryptedChat, EncryptedScreenSession, CanisterCiphertextTransport, IndexedDbStateStore, BrowserMlsWorker, scopeKey, openState } from './verification.js';
import { verifyBrowserSetup } from './browser-setup-check.mjs';
import { verifyBrowserVault } from './browser-vault-check.mjs';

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
    await verifyTypedDelivery(base, store, keys);
    tests.push('real WASM workers use typed canister-contract fixture pages with sealed delivery cursors and no refresh replay');
    tests.push('isolated screen sessions display bidirectional exact text through real WASM and typed ciphertext fixture, not live accounts');
    await verifyBrowserSetup(base);
    tests.push('durable nonextractable browser keys, actual worker enrollment signatures, two-party setup codes, exact lost-Welcome readback, bidirectional messages and browser reopening');
    await verifyBrowserSetup(base, true);
    tests.push('automatic sign-in enrollment, public-package exchange without codes, peer wait, exact lost-Welcome recovery, bidirectional ciphertext and restored histories');
    await verifyBrowserSetup(base, true, true);
    tests.push('one persistent browser alternates A/B sign-in, restores separate sealed keys, decrypts five queued messages and refuses signed-out connections without codes');
    await verifyRenewedGroups(base);
    tests.push('fresh MLS generations in both groups retain original conversation IDs and reject old-generation state and ciphertext');
    await verifyBrowserVault(base);
    tests.push('browser vault rejects foreign-account records, device/key replacement, stale CAS, closed sessions and cancellation during key sealing');
    return { passed: tests.length, tests, offlineOnly: true, authenticatedDevAcceptance: false,
      roundtripMaxMs: Math.max(...times), sends: sendCount };
  } finally { aChat.close(); bChat.close(); store.close(); }
}

// Exact service-shaped fixture, NOT an installed DEV canister or signed-in account.
async function verifyTypedDelivery(base, store, keys) {
  const aOwner = Principal.fromUint8Array(new Uint8Array([10, 11, 12, 2]));
  const bOwner = Principal.fromUint8Array(new Uint8Array([13, 14, 15, 2]));
  const aScope = { ...base, conversationId: 'offline-typed-delivery', principal: aOwner.toText(), deviceId: 'device-a' };
  const bScope = { ...base, conversationId: 'offline-typed-delivery', principal: bOwner.toText(), deviceId: 'device-b' };
  const a = new DevMlsDevice(encode(aScope)); const b = new DevMlsDevice(encode(bScope));
  const roster = { revision: '1', members: [
    { principal: aScope.principal, deviceId: 'device-a', signingKey: Array.from(a.signing_public_key()) },
    { principal: bScope.principal, deviceId: 'device-b', signingKey: Array.from(b.signing_public_key()) },
  ] };
  a.create_group();
  const welcome = a.add_member(b.key_package(), encode(roster.members[1]));
  b.join(welcome, encode(roster));
  const aState = a.snapshot(), bState = b.snapshot(); a.free(); b.free();
  const records = []; let sequence = 0n;
  const service = {
    read_private_chat_state: async () => ({ Ok: { conversation_id: aScope.conversationId, revision: 1n, epoch: 1n,
      accepted: [aOwner, bOwner], welcome: [welcome], records: [], next_sequence: sequence + 1n,
      members: roster.members.map((m, i) => ({ owner: i ? bOwner : aOwner, device_id: m.deviceId,
        signing_key: new Uint8Array(m.signingKey), registry_revision: 2n })) } }),
    send_private_chat_ciphertext: async (id, envelope) => {
      assert(id === aScope.conversationId, 'exact canister conversation');
      assert(Object.keys(envelope).sort().join(',') === 'ciphertext,header', 'no plaintext in canister write');
      const receipt = { envelope, sequence: ++sequence, created_at_ms: 2000n + sequence };
      records.push(receipt); return { Ok: receipt };
    },
    read_private_chat_ciphertext: async (_id, _device, messageId) => ({ Ok: records.filter(r => r.envelope.header.message_id === messageId) }),
    read_private_chat_ciphertext_page: async (_id, _device, after, limit) => {
      const remaining = records.filter(r => r.sequence > after), page = remaining.slice(0, Number(limit));
      return { Ok: { records: page, next_sequence: remaining.length > page.length ? [page.at(-1).sequence] : [] } };
    },
  };
  const aChat = new DevEncryptedChat(aScope, keys[0], store, new CanisterCiphertextTransport(aScope, service), () => new BrowserMlsWorker());
  let bChat = new DevEncryptedChat(bScope, keys[1], store, new CanisterCiphertextTransport(bScope, service), () => new BrowserMlsWorker());
  try {
    await aChat.initialize(aState); await bChat.initialize(bState); aState.fill(0); bState.fill(0);
    for (let i = 0; i < 10; i++) {
      const [sender, receiver] = i % 2 ? [bChat, aChat] : [aChat, bChat];
      const body = `Typed ciphertext delivery ${i} ⚽`;
      await sender.send(body, `typed-${i}`, 2000 + i);
      assert(await receiver.sync() > 0, 'receiver delivers a ciphertext page');
      assert((await receiver.history()).at(-1).body === body, 'typed receiving worker decrypts exact text');
      await sender.sync();
      assert(await receiver.sync() === 0, 'refresh does not replay decrypted messages');
    }
    bChat.close();
    bChat = new DevEncryptedChat(bScope, keys[1], store, new CanisterCiphertextTransport(bScope, service), () => new BrowserMlsWorker());
    assert(await bChat.sync() === 0, 'sealed cursor survives session restore');
    await aChat.send('Typed restore receives next ciphertext', 'typed-restored', 3000);
    assert(await bChat.sync() === 1, 'restored cursor receives next ciphertext');
    assert((await bChat.history()).at(-1).body === 'Typed restore receives next ciphertext', 'restored worker decrypts');
    assert(records.every(r => !new TextDecoder().decode(r.envelope.ciphertext).includes('Typed ciphertext delivery')), 'fixture stored ciphertext only');
    const aScreen = new EncryptedScreenSession(aScope, aChat), bScreen = new EncryptedScreenSession(bScope, bChat);
    try {
      await Promise.all([aScreen.refresh(), bScreen.refresh()]);
      for (let i = 0; i < 4; i++) {
        const [sender, receiver] = i % 2 ? [bScreen, aScreen] : [aScreen, bScreen];
        const text = `Encrypted screen account message ${i} ⚽`;
        assert(await sender.send(text), 'screen send confirms ciphertext');
        await receiver.refresh();
        assert(receiver.getSnapshot().messages.at(-1).body === text, 'receiving screen exposes exact decrypted text');
        assert(receiver.getSnapshot().messages.at(-1).delivery === 'confirmed', 'screen confirms after sealed save');
        assert(sender.getSnapshot().messages.at(-1).body === text, 'sender screen shows exact own message');
      }
      const writes = records.length;
      await Promise.all([aScreen.refresh(), bScreen.refresh()]);
      assert(records.length === writes, 'screen refresh does not retransmit');
      assert(aScreen.getSnapshot().messages.length === bScreen.getSnapshot().messages.length, 'both screen histories agree');
    } finally { aScreen.close(); bScreen.close(); }
  } finally { aChat.close(); bChat.close(); }
}
// Real MLS cryptography; synthetic principals/relay only, never live acceptance.
async function verifyRenewedGroups(base) {
  for (const messagingCanister of ['gzgek-byaaa-aaac5-aadwq-cai', 'f4s7b-4qaaa-aaac5-aad5a-cai']) {
    const own = { ...base, messagingCanister, generation: '2', principal: Principal.fromUint8Array(new Uint8Array([71,2,3,2])).toText(), deviceId: 'renewed-a' };
    const peer = { ...own, principal: Principal.fromUint8Array(new Uint8Array([72,2,3,2])).toText(), deviceId: 'renewed-b' };
    let a = new DevMlsDevice(encode(own)); const b = new DevMlsDevice(encode(peer));
    try {
      const roster = { revision: '2', members: [own,peer].map((s,i) => ({ principal: s.principal, deviceId: s.deviceId, signingKey: Array.from((i ? b : a).signing_public_key()) })) };
      a.create_group(); b.join(a.add_member(b.key_package(), encode(roster.members[1])), encode(roster));
      const header = { conversation: conversationKey(own), revision: '2', epoch: '1', senderPrincipal: own.principal, senderDeviceId: own.deviceId, messageId: 'renewed-message' };
      const wire = a.encrypt(new TextEncoder().encode('After confirmed device renewal'), encode(header), encode(roster));
      assert(new TextDecoder().decode(b.decrypt(wire, encode(header), encode(roster))) === 'After confirmed device renewal', 'renewed group decrypts exact text');
      const saved = a.snapshot(); a.free(); a = DevMlsDevice.restore(encode(own), saved);
      await rejected(() => DevMlsDevice.restore(encode({ ...own, generation: undefined }), saved), 'old generation cannot restore renewed keys');
      const reply = { ...header, senderPrincipal: peer.principal, senderDeviceId: peer.deviceId, messageId: 'renewed-reply' };
      const response = b.encrypt(new TextEncoder().encode('Encrypted reply after refresh'), encode(reply), encode(roster));
      assert(new TextDecoder().decode(a.decrypt(response, encode(reply), encode(roster))) === 'Encrypted reply after refresh', 'renewed restored group receives reply');
      await rejected(() => a.decrypt(response, encode({ ...reply, conversation: conversationKey({ ...own, generation: undefined }) }), encode(roster)), 'old-generation AAD refused');
    } finally { a.free(); b.free(); }
  }
}
