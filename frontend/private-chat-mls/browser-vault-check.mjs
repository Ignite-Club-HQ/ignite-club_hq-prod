import { Principal, BrowserDeviceVault } from './verification.js';

const assert = (ok, label) => { if (!ok) throw new Error(label); };
const refused = async (work, stage, label) => {
  let failure; try { await work(); } catch (error) { failure = error; }
  assert(failure?.stage === stage, label);
};
const key = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
const payload = () => ({ version: 1, stage: 'device', snapshot: new Uint8Array([7, 8, 9]),
  signingKey: new Uint8Array(32).fill(5), keyPackage: new Uint8Array([1, 2, 3]) });

// Actual browser WebCrypto/IndexedDB, but synthetic test principals and state.
// No login, service requests, production data or private credential exports.
export async function verifyBrowserVault(base) {
  const scope = { ...base, conversationId: `vault-${crypto.randomUUID()}`, deviceId: 'vault-device-a',
    principal: Principal.fromUint8Array(new Uint8Array([41, 2, 3, 2])).toText() };
  const otherScope = { ...scope, principal: Principal.fromUint8Array(new Uint8Array([42, 2, 3, 2])).toText() };
  const a = await BrowserDeviceVault.open(scope), b = await BrowserDeviceVault.open(otherScope);
  const signal = new AbortController().signal;
  try {
    const first = await a.save(scope, await key(), null, payload(), signal);
    assert(first.sealed.revision === '0' && first.key.extractable === false, 'sealed nonextractable initial key');
    assert(Object.keys(first).sort().join(',') === 'key,scope,sealed', 'only sealed payload and CryptoKey persist');
    assert((await a.unlock(first)).snapshot.join(',') === '7,8,9', 'own browser decrypts exact saved snapshot');
    await refused(() => crypto.subtle.exportKey('raw', first.key).catch(() => { throw { stage: 'storage' }; }), 'storage', 'private storage key export refused');
    assert(await b.read() === undefined, 'other signed-in account has no device record');
    await refused(() => b.unlock(first), 'scope', 'foreign account cannot unlock a retained device record');
    await refused(() => a.save({ ...scope, deviceId: 'replacement-device' }, first.key, '0', payload(), signal), 'conflict', 'CAS cannot replace the enrolled browser device');
    await refused(async () => a.save(scope, await key(), '0', payload(), signal), 'storage', 'CAS cannot silently replace the device storage key');
    const second = await a.save(scope, first.key, '0', payload(), signal);
    assert(second.sealed.revision === '1', 'same device and key advance exactly once');
    await refused(() => a.save(scope, first.key, '0', payload(), signal), 'conflict', 'stale setup cannot overwrite current device');
    assert((await a.read()).sealed.revision === '1', 'failed saves preserve acknowledged key revision');
    const cancelled = new AbortController(); cancelled.abort();
    await refused(() => a.replace(second, { ...scope, deviceId: 'confirmed-new-device' }, payload(), cancelled.signal), 'session', 'abandoned replacement keeps the original signer');
    assert((await a.read()).scope.deviceId === scope.deviceId, 'cancelled replacement does not change current device');
    const replacement = await a.replace(second, { ...scope, deviceId: 'confirmed-new-device' }, payload(), signal);
    assert(replacement.scope.deviceId === 'confirmed-new-device' && replacement.sealed.revision === '2', 'explicit replacement commits one exact CAS');
    assert((await a.unlock(second)).snapshot.join(',') === '7,8,9', 'retained old signer remains decryptable with its original key');
    await refused(() => a.save(scope, first.key, '1', payload(), signal), 'conflict', 'old setup cannot take over a confirmed replacement');
    a.close();
    await refused(() => a.unlock(second), 'session', 'closed account cannot unlock retained record');
    await refused(() => a.read(), 'session', 'closed vault refuses reads');
    const reopened = await BrowserDeviceVault.open(scope);
    try { assert((await reopened.unlock(await reopened.read())).snapshot.length === 3, 'same profile can reopen its sealed device'); }
    finally { reopened.close(); }
  } finally { a.close(); b.close(); }

  // Reproduce cancellation while crypto is asynchronous, before any IDB write.
  const cancelledScope = { ...scope, conversationId: `cancel-${crypto.randomUUID()}` };
  const cancelled = await BrowserDeviceVault.open(cancelledScope);
  const controller = new AbortController(); const storageKey = await key();
  const descriptor = Object.getOwnPropertyDescriptor(crypto.subtle, 'encrypt');
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  Object.defineProperty(crypto.subtle, 'encrypt', { configurable: true, value: async (...args) => {
    const ciphertext = await encrypt(...args); controller.abort(); return ciphertext;
  } });
  try {
    await refused(() => cancelled.save(cancelledScope, storageKey, null, payload(), controller.signal), 'session', 'cancelled key sealing refuses save');
    assert(await cancelled.read() === undefined, 'cancellation during crypto commits no browser credential');
  } finally {
    if (descriptor) Object.defineProperty(crypto.subtle, 'encrypt', descriptor);
    else delete crypto.subtle.encrypt;
    cancelled.close();
  }
  return { offlineOnly: true, signedInDevAcceptance: false };
}