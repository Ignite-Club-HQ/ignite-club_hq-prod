import { decimal, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';
import { openState, sealState, type StateStore } from './sealedState';

// Opaque byte snapshots must come from a reviewed non-synthetic MLS worker.
// This coordinator is not that worker, does not enroll devices and cannot send.
export interface ProtocolCandidate {
  mutate(operation: Uint8Array, signal: AbortSignal): Promise<void>;
  exportSealedPayload(): Promise<Uint8Array>; // protocol + history + exact ciphertext outbox
  dispose(): void; // idempotently terminate/zeroize worker memory, including on ALL failures
}
export interface CandidateFactory {
  restore(acknowledgedPayload: Uint8Array, signal: AbortSignal): Promise<ProtocolCandidate>;
}

export class CandidateCommitSession {
  private readonly lifetime = new AbortController();
  private key: CryptoKey | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly scope: PrivateChatScope;
  private readonly boundScope: string;
  private readonly plaintextBuffers = new Set<Uint8Array>();
  private readonly candidates = new Set<ProtocolCandidate>();

  constructor(scope: PrivateChatScope, key: CryptoKey, private readonly store: StateStore,
    private readonly factory: CandidateFactory) {
    this.scope = Object.freeze({ ...scope });
    this.boundScope = scopeKey(this.scope);
    this.key = key;
  }

  close(): void {
    this.key = undefined;
    this.lifetime.abort();
    for (const buffer of this.plaintextBuffers) buffer.fill(0);
    this.plaintextBuffers.clear();
    for (const candidate of this.candidates) candidate.dispose();
    this.candidates.clear();
  }

  private check(signal: AbortSignal): CryptoKey {
    if (signal.aborted || this.lifetime.signal.aborted || !this.key) throw new PrivateChatError('session');
    return this.key;
  }

  async initialize(payload: Uint8Array): Promise<void> {
    const signal = this.lifetime.signal;
    const key = this.check(signal);
    const record = await sealState(this.scope, '0', key, payload);
    this.check(signal);
    await this.store.compareAndSwap(this.boundScope, null, record, signal);
    this.check(signal);
  }

  commit(operation: Uint8Array, authorizeCurrent: (signal: AbortSignal) => Promise<void>, callerSignal?: AbortSignal): Promise<string> {
    if (operation.length > 64 * 1024) return Promise.reject(new PrivateChatError('storage'));
    const copy = operation.slice();
    this.plaintextBuffers.add(copy);
    const work = this.tail.catch(() => undefined).then(async () => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      this.lifetime.signal.addEventListener('abort', abort, { once: true });
      callerSignal?.addEventListener('abort', abort, { once: true });
      if (callerSignal?.aborted || this.lifetime.signal.aborted) controller.abort();
      let original: Uint8Array | undefined;
      let exported: Uint8Array | undefined;
      let candidate: ProtocolCandidate | undefined;
      try {
        const key = this.check(controller.signal);
        await authorizeCurrent(controller.signal); // future real server check, never local role flags
        this.check(controller.signal);
        const stored = await this.store.read(this.boundScope);
        this.check(controller.signal);
        if (!stored) throw new PrivateChatError('storage');
        original = await openState(this.scope, stored.revision, key, stored);
        this.plaintextBuffers.add(original);
        this.check(controller.signal);
        candidate = await this.factory.restore(original, controller.signal);
        this.candidates.add(candidate);
        this.check(controller.signal);
        await candidate.mutate(copy, controller.signal);
        this.check(controller.signal);
        exported = await candidate.exportSealedPayload();
        this.plaintextBuffers.add(exported);
        this.check(controller.signal);
        const revision = (decimal(stored.revision) + 1n).toString();
        const sealed = await sealState(this.scope, revision, key, exported);
        this.check(controller.signal);
        await authorizeCurrent(controller.signal);
        this.check(controller.signal);
        // Even if another tab raced us, atomic CAS rejects this whole candidate.
        await this.store.compareAndSwap(this.boundScope, stored.revision, sealed, controller.signal);
        this.check(controller.signal);
        // No live protocol object survives. Next mutation restores acknowledged
        // state, including after an unknown CAS result. Never automatically resend.
        return revision;
      } finally {
        try { candidate?.dispose(); } finally {
          original?.fill(0); exported?.fill(0); copy.fill(0);
          if (original) this.plaintextBuffers.delete(original);
          if (exported) this.plaintextBuffers.delete(exported);
          this.plaintextBuffers.delete(copy);
          if (candidate) this.candidates.delete(candidate);
          this.lifetime.signal.removeEventListener('abort', abort);
          callerSignal?.removeEventListener('abort', abort);
        }
      }
    });
    this.tail = work;
    return work;
  }
}