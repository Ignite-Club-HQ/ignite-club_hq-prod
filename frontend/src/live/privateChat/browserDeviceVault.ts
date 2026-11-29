import { pack, unpack } from './mlsPayload';
import { openState, sealState, type SealedState } from './sealedState';
import { decimal, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';
import { sameBytes, type SetupOffer } from './setupCode';

export type SetupPayload = { version: 1; stage: 'device' | 'group'; snapshot: Uint8Array;
  signingKey: Uint8Array; keyPackage: Uint8Array; registryRevision?: string; peer?: SetupOffer; welcome?: Uint8Array; chatInitialized?: boolean };
type Record = { scope: PrivateChatScope; key: CryptoKey; sealed: SealedState };

// Browser-only device custody. Nonextractable origin-scoped CryptoKeys are
// persisted by structured clone, never serialized/exported or sent to a server.
// This is not a hardware vault and does not defend against same-origin XSS.
export class BrowserDeviceVault {
  private constructor(private readonly db: IDBDatabase, private readonly slot: string) {}
  static async open(scope: PrivateChatScope): Promise<BrowserDeviceVault> {
    const slot = scopeKey({ ...scope, deviceId: 'browser-setup-slot' });
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new PrivateChatError('storage')); return; }
      const request = indexedDB.open('ignite_private_chat_browser_devices', 1);
      let blocked = false;
      request.onupgradeneeded = () => request.result.createObjectStore('devices');
      request.onerror = () => reject(new PrivateChatError('storage'));
      request.onblocked = () => { blocked = true; reject(new PrivateChatError('storage')); };
      request.onsuccess = () => {
        if (blocked) { request.result.close(); return; }
        request.result.onversionchange = () => request.result.close(); resolve(request.result);
      };
    });
    return new BrowserDeviceVault(db, slot);
  }
  close(): void { this.db.close(); }
  async read(): Promise<Record | undefined> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('devices', 'readonly'); const request = tx.objectStore('devices').get(this.slot);
      tx.oncomplete = () => {
        const result: Record | undefined = request.result;
        if (result && scopeKey({ ...result.scope, deviceId: 'browser-setup-slot' }) !== this.slot) { reject(new PrivateChatError('scope')); return; }
        resolve(result);
      };
      tx.onabort = tx.onerror = () => reject(new PrivateChatError('storage'));
    });
  }
  async unlock(record: Record): Promise<SetupPayload> {
    const raw = await openState(record.scope, record.sealed.revision, record.key, record.sealed);
    try {
      const value = unpack<SetupPayload>(raw);
      if (value.version !== 1 || !['device', 'group'].includes(value.stage) || !(value.snapshot instanceof Uint8Array) ||
        !(value.signingKey instanceof Uint8Array) || value.signingKey.length !== 32 || !(value.keyPackage instanceof Uint8Array) ||
        value.keyPackage.length === 0 || value.keyPackage.length > 16_384) throw new PrivateChatError('storage');
      if (value.registryRevision !== undefined) decimal(value.registryRevision);
      return value;
    } finally { raw.fill(0); }
  }
  async save(scope: PrivateChatScope, key: CryptoKey, previous: string | null, payload: SetupPayload, signal: AbortSignal): Promise<Record> {
    if (signal.aborted || scopeKey({ ...scope, deviceId: 'browser-setup-slot' }) !== this.slot) throw new PrivateChatError('scope');
    const raw = pack(payload);
    let sealed: SealedState;
    try { sealed = await sealState(scope, previous === null ? '0' : (decimal(previous) + 1n).toString(), key, raw); }
    finally { raw.fill(0); }
    const next = { scope: Object.freeze({ ...scope }), key, sealed };
    await new Promise<void>((resolve, reject) => {
      const tx = this.db.transaction('devices', 'readwrite'); const store = tx.objectStore('devices');
      const abort = () => { try { tx.abort(); } catch { /* caller performs exact readback */ } };
      signal.addEventListener('abort', abort, { once: true });
      const read = store.get(this.slot); let conflict = false;
      read.onsuccess = () => {
        const old: Record | undefined = read.result;
        if ((old?.sealed.revision ?? null) !== previous) { conflict = true; tx.abort(); return; }
        store.put(next, this.slot);
      };
      const clean = () => signal.removeEventListener('abort', abort);
      tx.oncomplete = () => { clean(); resolve(); };
      tx.onabort = tx.onerror = () => { clean(); reject(new PrivateChatError(conflict ? 'conflict' : 'storage')); };
    });
    if (signal.aborted) throw new PrivateChatError('session');
    // Verify structured-cloned key custody and exact sealed readback BEFORE any
    // enrollment or Welcome publication, not just the transaction's success.
    const saved = await this.read();
    if (!saved || saved.sealed.revision !== sealed.revision || !sameBytes(saved.sealed.ciphertext, sealed.ciphertext) ||
      !sameBytes(saved.sealed.nonce, sealed.nonce)) throw new PrivateChatError('storage');
    const checked = await this.unlock(saved); checked.snapshot.fill(0);
    return saved;
  }
}