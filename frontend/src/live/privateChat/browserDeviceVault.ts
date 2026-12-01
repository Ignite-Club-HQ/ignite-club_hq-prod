import { pack, unpack } from './mlsPayload';
import { openState, sealState, type SealedState } from './sealedState';
import { decimal, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';
import { sameBytes, type SetupOffer } from './setupCode';
import { loadDeviceKey, usesNativeKeyCustody } from './deviceKeyCustody';

export type SetupPayload = { version: 1; stage: 'device' | 'group'; snapshot: Uint8Array;
  signingKey: Uint8Array; keyPackage: Uint8Array; registryRevision?: string; peer?: SetupOffer; welcome?: Uint8Array; chatInitialized?: boolean };
type Record = { scope: PrivateChatScope; key: CryptoKey; sealed: SealedState; nativeKeySlot?: string };

// Browser-only device custody. Nonextractable origin-scoped CryptoKeys are
// persisted by structured clone, never serialized/exported or sent to a server.
// This is not a hardware vault and does not defend against same-origin XSS.
export class BrowserDeviceVault {
  get slotId(): string { return this.slot; }
  private closed = false;
  private readonly writes = new Set<IDBTransaction>();
  private constructor(private readonly db: IDBDatabase, private readonly slot: string) {}
  private check(signal?: AbortSignal): void {
    if (this.closed || signal?.aborted) throw new PrivateChatError('session');
  }
  private checkScope(scope: PrivateChatScope): void {
    if (scopeKey({ ...scope, deviceId: 'browser-setup-slot' }) !== this.slot) throw new PrivateChatError('scope');
  }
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
  close(): void {
    this.closed = true;
    for (const tx of this.writes) { try { tx.abort(); } catch { /* completed writes remain scope-bound */ } }
    this.db.close();
  }
  async read(): Promise<Record | undefined> {
    this.check();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('devices', 'readonly'); const request = tx.objectStore('devices').get(this.slot);
      tx.oncomplete = () => {
        try {
          this.check();
          const result: Record | undefined = request.result;
          if (result) this.checkScope(result.scope);
          if (result && (result as { nativeKey?: boolean }).nativeKey) {
            const nativeKeySlot = result.nativeKeySlot ?? this.slot;
            const bootstrap = scopeKey({ ...result.scope, deviceId: 'browser-setup-slot', conversationId: 'device-bootstrap', generation: undefined });
            if (nativeKeySlot !== this.slot && nativeKeySlot !== bootstrap) throw new PrivateChatError('scope');
            loadDeviceKey(nativeKeySlot).then(key => { try { this.check(); resolve({ scope: result.scope, sealed: result.sealed, key, nativeKeySlot }); } catch (e) { reject(e); } }, reject);
            return;
          }
          resolve(result);
        } catch (error) { reject(error instanceof PrivateChatError ? error : new PrivateChatError('storage')); }
      };
      tx.onabort = tx.onerror = () => reject(new PrivateChatError('storage'));
    });
  }
  async unlock(record: Record): Promise<SetupPayload> {
    this.check(); this.checkScope(record.scope);
    const raw = await openState(record.scope, record.sealed.revision, record.key, record.sealed);
    try {
      this.check();
      const value = unpack<SetupPayload>(raw);
      if (value.version !== 1 || !['device', 'group'].includes(value.stage) || !(value.snapshot instanceof Uint8Array) ||
        !(value.signingKey instanceof Uint8Array) || value.signingKey.length !== 32 || !(value.keyPackage instanceof Uint8Array) ||
        value.keyPackage.length === 0 || value.keyPackage.length > 16_384) throw new PrivateChatError('storage');
      if (value.registryRevision !== undefined) decimal(value.registryRevision);
      return value;
    } finally { raw.fill(0); }
  }
  async save(scope: PrivateChatScope, key: CryptoKey, previous: string | null, payload: SetupPayload, signal: AbortSignal, nativeKeySlot?: string): Promise<Record> {
    this.check(signal); this.checkScope(scope);
    if (previous !== null) {
      const current = await this.read(); this.check(signal);
      if (!current || current.sealed.revision !== previous || scopeKey(current.scope) !== scopeKey(scope)) throw new PrivateChatError('conflict');
      // A revision update cannot replace the enrolled device or silently switch
      // its storage key. Check continuity before sealing, then CAS below.
      const original = await openState(scope, previous, key, current.sealed);
      original.fill(0); this.check(signal);
    }
    const raw = pack(payload);
    let sealed: SealedState;
    try { sealed = await sealState(scope, previous === null ? '0' : (decimal(previous) + 1n).toString(), key, raw); }
    finally { raw.fill(0); }
    this.check(signal); // Cancellation during WebCrypto must precede any write.
    const next = { scope: Object.freeze({ ...scope }), key, sealed, nativeKeySlot };
    await new Promise<void>((resolve, reject) => {
      const tx = this.db.transaction('devices', 'readwrite'); const store = tx.objectStore('devices');
      this.writes.add(tx);
      const abort = () => { try { tx.abort(); } catch { /* caller performs exact readback */ } };
      signal.addEventListener('abort', abort, { once: true });
      const read = store.get(this.slot); let conflict = false;
      read.onsuccess = () => {
        if (this.closed || signal.aborted) { abort(); return; }
        const old: Record | undefined = read.result;
        if ((old?.sealed.revision ?? null) !== previous || (old && scopeKey(old.scope) !== scopeKey(scope))) { conflict = true; tx.abort(); return; }
        // Phones keep the key in Keystore/Keychain; IndexedDB holds only the sealed state.
        store.put(usesNativeKeyCustody() ? { scope: next.scope, sealed: next.sealed, nativeKey: true, nativeKeySlot: nativeKeySlot ?? old?.nativeKeySlot ?? this.slot } : next, this.slot);
      };
      const clean = () => { signal.removeEventListener('abort', abort); this.writes.delete(tx); };
      tx.oncomplete = () => { clean(); resolve(); };
      tx.onabort = tx.onerror = () => { clean(); reject(new PrivateChatError(this.closed || signal.aborted ? 'session' : conflict ? 'conflict' : 'storage')); };
    });
    this.check(signal);
    // Verify structured-cloned key custody and exact sealed readback BEFORE any
    // enrollment or Welcome publication, not just the transaction's success.
    const saved = await this.read(); this.check(signal);
    if (!saved || saved.sealed.revision !== sealed.revision || !sameBytes(saved.sealed.ciphertext, sealed.ciphertext) ||
      !sameBytes(saved.sealed.nonce, sealed.nonce)) throw new PrivateChatError('storage');
    const checked = await this.unlock(saved); checked.snapshot.fill(0); this.check(signal);
    return saved;
  }
  // Called only by the explicit replacement action. Journal the old sealed
  // signer under its immutable device scope; never discard historical keys.
  async replace(record: Record, scope: PrivateChatScope, payload: SetupPayload, signal: AbortSignal): Promise<Record> {
    this.check(signal); this.checkScope(scope);
    const original = await this.unlock(record); original.snapshot.fill(0);
    const raw = pack(payload);
    let sealed: SealedState;
    try { sealed = await sealState(scope, (decimal(record.sealed.revision) + 1n).toString(), record.key, raw); }
    finally { raw.fill(0); }
    this.check(signal);
    const next = { scope: Object.freeze({ ...scope }), key: record.key, sealed, nativeKeySlot: record.nativeKeySlot };
    await new Promise<void>((resolve, reject) => {
      const tx = this.db.transaction('devices', 'readwrite'); const store = tx.objectStore('devices');
      this.writes.add(tx);
      const abort = () => { try { tx.abort(); } catch { /* already finished */ } };
      signal.addEventListener('abort', abort, { once: true });
      const read = store.get(this.slot); let conflict = false;
      read.onsuccess = () => {
        if (this.closed || signal.aborted) { abort(); return; }
        const old: Record | undefined = read.result;
        if (!old || old.sealed.revision !== record.sealed.revision || scopeKey(old.scope) !== scopeKey(record.scope)) { conflict = true; abort(); return; }
        store.put(old, this.slot + ':retained:' + record.scope.deviceId);
        store.put(usesNativeKeyCustody() ? { scope: next.scope, sealed, nativeKey: true, nativeKeySlot: record.nativeKeySlot ?? this.slot } : next, this.slot);
      };
      const clean = () => { this.writes.delete(tx); signal.removeEventListener('abort', abort); };
      tx.oncomplete = () => { clean(); resolve(); };
      tx.onabort = tx.onerror = () => { clean(); reject(new PrivateChatError(conflict ? 'conflict' : 'storage')); };
    });
    const saved = await this.read(); this.check(signal);
    if (!saved || scopeKey(saved.scope) !== scopeKey(scope) || !sameBytes(saved.sealed.ciphertext, sealed.ciphertext)) throw new PrivateChatError('storage');
    const checked = await this.unlock(saved); checked.snapshot.fill(0);
    return saved;
  }

}