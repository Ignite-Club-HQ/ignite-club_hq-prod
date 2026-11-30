import type { CandidateFactory, ProtocolCandidate } from './candidateCommit';
import { pack, readPayload, unpack, type MlsMutation, type MlsPayload } from './mlsPayload';
import { decimal, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';
import type { MlsWorkerFactory, MlsWorkerPort } from './workerProtocol';

export class MlsCandidateFactory implements CandidateFactory {
  constructor(private readonly scope: PrivateChatScope, private readonly workers: MlsWorkerFactory) { scopeKey(scope); }

  async restore(acknowledgedPayload: Uint8Array, signal: AbortSignal): Promise<ProtocolCandidate> {
    if (signal.aborted) throw new PrivateChatError('session');
    const state = readPayload(acknowledgedPayload);
    let worker: MlsWorkerPort | undefined;
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      worker?.dispose();
      state.snapshot.fill(0);
      state.history.length = 0; state.outbox.length = 0;
    };
    return {
      mutate: async (bytes, mutationSignal) => {
        if (disposed || mutationSignal.aborted) throw new PrivateChatError('session');
        const op = unpack<MlsMutation>(bytes);
        if (op.kind === 'prune') {
          if (!Number.isSafeInteger(op.beforeMs) || op.beforeMs < 0) throw new PrivateChatError('scope');
          state.history = state.history.filter(message => message.sentAtMs > op.beforeMs);
          state.outbox = state.outbox.filter(item => state.history.some(message => message.id === item.envelope.header.messageId));
          return;
        }
        if (op.kind === 'acknowledge') {
          const item = state.outbox.find(item => item.envelope.header.messageId === op.messageId);
          if (!item) throw new PrivateChatError('conflict');
          state.outbox = state.outbox.map(entry => entry === item ? { ...entry, status: 'acknowledged' } : entry);
          return;
        }
        if (op.kind !== 'send' && op.kind !== 'receive' && op.kind !== 'deliver') throw new PrivateChatError('scope');
        const header = op.envelope.header;
        if (op.kind === 'deliver') {
          if (decimal(op.sequence) !== decimal(state.deliverySequence ?? '0') + 1n) throw new PrivateChatError('conflict');
          if (header.senderPrincipal === this.scope.principal && header.senderDeviceId === this.scope.deviceId) {
            const item = state.outbox.find(item => item.envelope.header.messageId === header.messageId);
            const own = item?.envelope.header;
            if (!item || !own || own.conversation !== header.conversation || own.revision !== header.revision || own.epoch !== header.epoch ||
                own.senderPrincipal !== header.senderPrincipal || own.senderDeviceId !== header.senderDeviceId || own.messageId !== header.messageId ||
                item.envelope.ciphertext.length !== op.envelope.ciphertext.length ||
                !item.envelope.ciphertext.every((byte, index) => byte === op.envelope.ciphertext[index])) throw new PrivateChatError('delivery');
            state.outbox = state.outbox.map(entry => entry === item ? { ...entry, status: 'acknowledged' } : entry);
            state.deliverySequence = op.sequence;
            return;
          }
        }
        if (!Number.isSafeInteger(op.sentAtMs) || op.sentAtMs < 0 || state.history.some(m => m.id === header.messageId)) throw new PrivateChatError('conflict');
        let plaintext: Uint8Array | undefined;
        try {
          // An exact server receipt changes only outbox status; it never needs
          // another WASM startup or a second cryptographic ratchet mutation.
          if (worker) throw new PrivateChatError('conflict');
          worker = this.workers();
          await worker.request({ kind: 'restore', scope: this.scope, snapshot: state.snapshot }, mutationSignal);
          if (op.kind === 'send') {
            if (typeof op.body !== 'string' || header.senderPrincipal !== this.scope.principal || header.senderDeviceId !== this.scope.deviceId) throw new PrivateChatError('scope');
            plaintext = new TextEncoder().encode(op.body);
            if (plaintext.length > 16 * 1024) throw new PrivateChatError('scope');
            const ciphertext = await worker.request({ kind: 'encrypt', header, roster: op.roster, plaintext }, mutationSignal);
            state.outbox.push({ envelope: { header, ciphertext }, status: 'pending' });
          } else {
            plaintext = await worker.request({ kind: 'decrypt', envelope: op.envelope, roster: op.roster }, mutationSignal);
            if (plaintext.length > 16 * 1024) throw new PrivateChatError('scope');
          }
          const body = new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
          state.history.push({ id: header.messageId, author: header.senderPrincipal, sentAtMs: op.sentAtMs, body });
          // Retention must never silently evict unacknowledged messages.
          while (state.history.length > 256) {
            const first = state.history[0];
            if (state.outbox.some(item => item.envelope.header.messageId === first.id && item.status === 'pending')) throw new PrivateChatError('storage');
            state.history.shift();
            state.outbox = state.outbox.filter(item => item.envelope.header.messageId !== first.id);
          }
          state.snapshot.fill(0);
          state.snapshot = await worker.request({ kind: 'snapshot' }, mutationSignal);
          if (op.kind === 'deliver') state.deliverySequence = op.sequence;
        } finally { plaintext?.fill(0); }
      },
      exportSealedPayload: async () => {
        if (disposed) throw new PrivateChatError('session');
        return pack(state satisfies MlsPayload);
      },
      dispose,
    };
  }
}