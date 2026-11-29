import { bytes, decimal, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';

export const MAX_DEVICE_STATE_BYTES = 4 * 1024 * 1024;
export type SealedState = Readonly<{
  version: 1;
  scope: string;
  revision: string;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}>;

function aad(scope: string, revision: string): ArrayBuffer {
  return bytes(new TextEncoder().encode(JSON.stringify(['ignite-private-device-state', 1, scope, revision])));
}

function validateKey(key: CryptoKey) {
  if (key.type !== 'secret' || key.extractable || key.algorithm.name !== 'AES-GCM' ||
      (key.algorithm as AesKeyAlgorithm).length !== 256 ||
      !key.usages.includes('encrypt') || !key.usages.includes('decrypt')) throw new PrivateChatError('storage');
}

// Caller supplies a platform-protected key; no native plugin, localStorage key,
// vetKey/name-key fallback or persistent web key is silently invented here.
export async function sealState(scope: PrivateChatScope, revision: string, key: CryptoKey, plaintext: Uint8Array): Promise<SealedState> {
  const boundScope = scopeKey(scope);
  decimal(revision);
  validateKey(key);
  if (plaintext.length > MAX_DEVICE_STATE_BYTES) throw new PrivateChatError('storage');
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  try {
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bytes(nonce),
      additionalData: aad(boundScope, revision), tagLength: 128 }, key, bytes(plaintext)));
    return { version: 1, scope: boundScope, revision, nonce, ciphertext };
  } catch { throw new PrivateChatError('storage'); }
}

export async function openState(scope: PrivateChatScope, expectedRevision: string, key: CryptoKey, record: SealedState): Promise<Uint8Array> {
  const boundScope = scopeKey(scope);
  decimal(expectedRevision);
  validateKey(key);
  if (record.version !== 1 || record.scope !== boundScope || record.revision !== expectedRevision ||
      record.nonce?.length !== 12 || record.ciphertext?.length < 16 ||
      record.ciphertext?.length > MAX_DEVICE_STATE_BYTES + 16) throw new PrivateChatError('storage');
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(record.nonce),
      additionalData: aad(boundScope, expectedRevision), tagLength: 128 }, key, bytes(record.ciphertext)));
  } catch { throw new PrivateChatError('storage'); }
}

export interface StateStore {
  read(scope: string): Promise<SealedState | undefined>;
  // A single atomic CAS replaces the whole sealed state/history/outbox; no async
  // crypto/network inside the storage transaction. An unknown outcome requires readback.
  compareAndSwap(scope: string, previous: string | null, next: SealedState, signal: AbortSignal): Promise<void>;
}

export class IndexedDbStateStore implements StateStore {
  private constructor(private readonly db: IDBDatabase) {}

  static open(): Promise<IndexedDbStateStore> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new PrivateChatError('storage')); return; }
      const request = indexedDB.open('ignite_private_chat_sealed_state', 1);
      let refused = false;
      request.onupgradeneeded = () => request.result.createObjectStore('sealed');
      request.onerror = () => reject(new PrivateChatError('storage'));
      request.onblocked = () => { refused = true; reject(new PrivateChatError('storage')); };
      request.onsuccess = () => {
        if (refused) { request.result.close(); return; }
        request.result.onversionchange = () => request.result.close();
        resolve(new IndexedDbStateStore(request.result));
      };
    });
  }

  close() { this.db.close(); }

  read(scope: string): Promise<SealedState | undefined> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('sealed', 'readonly');
      const request = tx.objectStore('sealed').get(scope);
      tx.oncomplete = () => resolve(request.result as SealedState | undefined);
      tx.onabort = () => reject(new PrivateChatError('storage'));
      tx.onerror = () => reject(new PrivateChatError('storage'));
    });
  }

  compareAndSwap(scope: string, previous: string | null, next: SealedState, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new PrivateChatError('session'));
    if (next.scope !== scope || decimal(next.revision) !== (previous === null ? 0n : decimal(previous) + 1n)) {
      return Promise.reject(new PrivateChatError('conflict'));
    }
    const stableNext = structuredClone(next);
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('sealed', 'readwrite');
      let failure: PrivateChatError | undefined;
      const abort = () => { failure = new PrivateChatError('session'); try { tx.abort(); } catch { /* completion is read back by caller */ } };
      signal.addEventListener('abort', abort, { once: true });
      const cleanup = () => signal.removeEventListener('abort', abort);
      const store = tx.objectStore('sealed');
      const request = store.get(scope);
      request.onsuccess = () => {
        const current = request.result as SealedState | undefined;
        if ((current?.revision ?? null) !== previous) {
          failure = new PrivateChatError('conflict');
          tx.abort();
          return;
        }
        store.put(stableNext, scope);
      };
      tx.oncomplete = () => { cleanup(); resolve(); };
      tx.onabort = () => { cleanup(); reject(failure ?? new PrivateChatError('storage')); };
      tx.onerror = () => { cleanup(); reject(failure ?? new PrivateChatError('storage')); };
    });
  }
}