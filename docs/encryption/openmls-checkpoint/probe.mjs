import init, { SyntheticDevice } from './pkg/ignite_synthetic_openmls_checkpoint.js';
import { syntheticSecret, sealSyntheticBackup, openSyntheticBackup } from './recovery.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
function assert(value, label) { if (!value) throw new Error(label); }
function equal(a, b) { return a.length === b.length && a.every((value, index) => value === b[index]); }
async function refused(action, label) {
  let didRefuse = false;
  try { await action(); } catch { didRefuse = true; }
  assert(didRefuse, label);
}
function quantile(values, fraction) {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.ceil(ordered.length * fraction) - 1];
}
function openStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('synthetic:ignite-openmls-checkpoint', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('records');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Synthetic encrypted store could not be opened'));
  });
}
function writeRecord(db, record, abort = false) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('records', 'readwrite');
    transaction.objectStore('records').put(record, 'synthetic:alice');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(new Error('Synthetic transaction aborted'));
    transaction.onerror = () => reject(new Error('Synthetic encrypted transaction failed'));
    if (abort) transaction.abort();
  });
}
function readRecord(db) {
  return new Promise((resolve, reject) => {
    const request = db.transaction('records').objectStore('records').get('synthetic:alice');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Synthetic encrypted record could not be read'));
  });
}

export async function runCheckpoint() {
  const tests = [];
  const resources = [];
  let db;
  const loadStart = performance.now();
  await init();
  const loadMs = performance.now() - loadStart;
  try {
    const setupStart = performance.now();
    const alice = new SyntheticDevice('synthetic:alice');
    const bob = new SyntheticDevice('synthetic:bob');
    const outsider = new SyntheticDevice('synthetic:outsider');
    resources.push(alice, bob, outsider);
    alice.create_group('synthetic:dm');
    outsider.create_group('synthetic:outsider-dm');
    const welcome = alice.add_member(bob.key_package());
    bob.join(welcome);
    const setupMs = performance.now() - setupStart;
    tests.push('two synthetic devices joined');
    await refused(() => new SyntheticDevice('real-user'), 'Real labels must be refused');
    tests.push('non-synthetic identities refused');

    const body = encoder.encode('Synthetic private message — ⚽ '.repeat(16));
    const roundtrip = [];
    const sendTimes = [];
    const readTimes = [];
    const sizes = [];
    let lastWire;
    for (let index = 0; index < 100; index++) {
      const sender = index % 2 === 0 ? alice : bob;
      const receiver = index % 2 === 0 ? bob : alice;
      const start = performance.now();
      const wire = sender.send(body);
      const encrypted = performance.now();
      const readback = receiver.receive(wire);
      const end = performance.now();
      assert(equal(body, readback), `Message ${index} did not read back exactly`);
      roundtrip.push(end - start);
      sendTimes.push(encrypted - start);
      readTimes.push(end - encrypted);
      sizes.push(wire.length);
      lastWire = wire;
    }
    tests.push('100 alternating Unicode messages read back exactly');
    await refused(() => alice.receive(lastWire), 'Consumed message replay must be refused');
    await refused(() => outsider.receive(lastWire), 'Outsider must not decrypt');
    await refused(() => bob.receive(new Uint8Array([0, 1])), 'Malformed wire must return an error, not trap');
    await refused(() => bob.receive(new Uint8Array(65537)), 'Oversized wire must be refused');
    tests.push('replay, outsider, malformed and oversized messages refused');

    const intact = alice.send(body);
    const altered = intact.slice();
    altered[altered.length - 1] ^= 1;
    await refused(() => bob.receive(altered), 'Tampered ciphertext must be refused');
    assert(equal(body, bob.receive(intact)), 'Tamper failure must not lose the genuine message');
    tests.push('tampering refused without consuming the genuine message');

    const snapshot = bob.snapshot();
    const restoreStart = performance.now();
    const restoredBob = SyntheticDevice.restore('synthetic:bob', snapshot);
    resources.push(restoredBob);
    const restoreMs = performance.now() - restoreStart;
    assert(equal(body, restoredBob.receive(alice.send(body))), 'Restored device must read the next message');
    await refused(() => SyntheticDevice.restore('synthetic:alice', snapshot), 'Wrong-device restore must be refused');
    tests.push('synthetic state restored and next message decrypted; wrong device refused');

    // Separate secret and local key. Neither is persisted or included in results.
    const recoverySecret = syntheticSecret();
    const localKey = syntheticSecret();
    const scope = ['synthetic:DEV', 'synthetic:alice', 'synthetic:dm', 'synthetic:device-a'];
    const durablePlaintext = encoder.encode(JSON.stringify({ revision: 1,
      state: Array.from(alice.snapshot()), history: ['synthetic retained history'], outbox: [] }));
    const backupStart = performance.now();
    const backup = await sealSyntheticBackup(durablePlaintext, recoverySecret, scope);
    const unlocked = await openSyntheticBackup(backup, recoverySecret, scope);
    const backupRoundtripMs = performance.now() - backupStart;
    assert(equal(durablePlaintext, unlocked), 'Personal-secret backup must restore exact state and history');
    await refused(() => openSyntheticBackup(backup, syntheticSecret(), scope), 'Wrong secret must fail');
    await refused(() => openSyntheticBackup(backup, recoverySecret,
      ['synthetic:PROD', ...scope.slice(1)]), 'Cross-environment recovery must fail');
    await refused(() => openSyntheticBackup(backup, recoverySecret,
      [scope[0], 'synthetic:administrator', ...scope.slice(2)]), 'Administrator scope must fail');
    await refused(() => openSyntheticBackup(backup, localKey, scope), 'Local key must not unlock recovery backup');
    const badBackup = { ...backup, ciphertext: backup.ciphertext.slice() };
    badBackup.ciphertext[0] ^= 1;
    await refused(() => openSyntheticBackup(badBackup, recoverySecret, scope), 'Altered backup must fail');
    tests.push('personal-secret recovery exact; wrong secret, administrator, DEV/PROD substitution and tampering refused');

    db = await openStore();
    const saved = await sealSyntheticBackup(durablePlaintext, localKey, scope);
    await writeRecord(db, saved);
    // Mutate a disposable candidate. Persist its state and exact ciphertext outbox
    // together before network delivery. Aborted writes discard the candidate.
    const candidate = SyntheticDevice.restore('synthetic:alice', alice.snapshot());
    resources.push(candidate);
    const pendingWire = candidate.send(body);
    const nextPlaintext = encoder.encode(JSON.stringify({ revision: 2,
      state: Array.from(candidate.snapshot()), history: ['synthetic retained history'],
      outbox: [{ id: 'synthetic:send-1', wire: Array.from(pendingWire) }] }));
    const nextRecord = await sealSyntheticBackup(nextPlaintext, localKey, scope);
    await refused(() => writeRecord(db, nextRecord, true), 'Aborted transaction must be rejected');
    assert(equal(durablePlaintext, await openSyntheticBackup(await readRecord(db), localKey, scope)),
      'Aborted transaction must preserve the previous complete state');
    await writeRecord(db, nextRecord);
    const reopenedRecord = await readRecord(db);
    assert(!decoder.decode(reopenedRecord.ciphertext).includes('synthetic retained history'),
      'Stored record must not contain readable history');
    const reopened = JSON.parse(decoder.decode(await openSyntheticBackup(reopenedRecord, localKey, scope)));
    assert(reopened.revision === 2 && equal(pendingWire, reopened.outbox[0].wire),
      'Retry must read back the exact previously persisted wire message');
    const reopenedAlice = SyntheticDevice.restore('synthetic:alice', new Uint8Array(reopened.state));
    resources.push(reopenedAlice);
    assert(equal(body, restoredBob.receive(new Uint8Array(reopened.outbox[0].wire))), 'Committed pending message must read back');
    assert(equal(body, restoredBob.receive(reopenedAlice.send(body))), 'Reopened sender ratchet must continue');
    tests.push('encrypted IndexedDB state/history/outbox atomic; abort preserves old state; exact retry and reopen succeed');

    const removal = reopenedAlice.remove_peer();
    restoredBob.receive(removal);
    const afterRemoval = reopenedAlice.send(body);
    await refused(() => restoredBob.receive(afterRemoval), 'Removed member must not read future messages');
    await refused(() => restoredBob.send(body), 'Removed member must not send');
    tests.push('removed member cannot decrypt future messages or send');
    recoverySecret.fill(0);
    localKey.fill(0);
    return { library: 'OpenMLS 0.9.0', syntheticOnly: true, tests, messages: 100,
      plaintextBytes: body.length, meanWireBytes: sizes.reduce((a, b) => a + b, 0) / sizes.length,
      wasmLoadMs: loadMs, setupMs, restoreMs, snapshotBytes: snapshot.length,
      backupBytes: backup.ciphertext.length, backupRoundtripMs,
      roundtripP50Ms: quantile(roundtrip, 0.5), roundtripP95Ms: quantile(roundtrip, 0.95),
      encryptP95Ms: quantile(sendTimes, 0.95), decryptP95Ms: quantile(readTimes, 0.95),
      vetKeyCalls: 0, liveServiceCalls: 0,
      acceptance: 'Synthetic only; not real DEV, phone, security audit or monthly cost acceptance' };
  } finally {
    for (const resource of resources) resource.free();
    if (db) db.close();
    indexedDB.deleteDatabase('synthetic:ignite-openmls-checkpoint');
  }
}