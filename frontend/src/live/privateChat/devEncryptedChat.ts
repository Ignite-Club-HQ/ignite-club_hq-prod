import { CandidateCommitSession } from './candidateCommit';
import { MlsCandidateFactory } from './mlsCandidate';
import { pack, readPayload, type MlsPayload } from './mlsPayload';
import { boundedId, canonicalPrincipal, conversationKey, decimal, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';
import { openState, type StateStore } from './sealedState';
import type { RetainedMessage } from './historyRecovery';
import type { MlsCiphertext, MlsHeader, MlsRoster, MlsWorkerFactory } from './workerProtocol';

export type CurrentPrivateChat = Readonly<{ scope: string; epoch: string; roster: MlsRoster }>;
export type CiphertextReceipt = Readonly<{ envelope: MlsCiphertext; sequence: string }>;
export type DeliveredCiphertext = CiphertextReceipt & Readonly<{ sentAtMs: number }>;
export type CiphertextPage = Readonly<{ records: readonly DeliveredCiphertext[]; nextSequence?: string }>;
export type PrivateChatViewMessage = RetainedMessage & Readonly<{ delivery: 'confirmed' | 'unconfirmed' }>;

// Contract for the FUTURE caller-bound consensus ciphertext endpoints. There
// is deliberately no legacy send_message adapter, actor cast, or role boolean.
export interface DevCiphertextTransport {
  authorize(signal: AbortSignal): Promise<CurrentPrivateChat>;
  send(envelope: MlsCiphertext, signal: AbortSignal): Promise<CiphertextReceipt>;
  readExact(messageId: string, signal: AbortSignal): Promise<CiphertextReceipt | undefined>;
  readPage?(afterSequence: string, limit: number, signal: AbortSignal): Promise<CiphertextPage>;
}

function sameEnvelope(a: MlsCiphertext, b: MlsCiphertext): boolean {
  // Structured-cloned worker/transport bytes can belong to another realm.
  // isView is unspoofable; the tag distinguishes unsigned byte views.
  if (!b || !ArrayBuffer.isView(b.ciphertext) || Object.prototype.toString.call(b.ciphertext) !== '[object Uint8Array]' || !b.header ||
      Object.keys(b).sort().join(',') !== 'ciphertext,header' ||
      Object.keys(b.header).sort().join(',') !== 'conversation,epoch,messageId,revision,senderDeviceId,senderPrincipal') return false;
  return a.header.conversation === b.header.conversation && a.header.revision === b.header.revision &&
    a.header.epoch === b.header.epoch && a.header.senderPrincipal === b.header.senderPrincipal &&
    a.header.senderDeviceId === b.header.senderDeviceId && a.header.messageId === b.header.messageId &&
    a.ciphertext.length === b.ciphertext.length &&
    a.ciphertext.every((value, index) => value === b.ciphertext[index]);
}

// Held integration coordinator: callable in bounded worker/transport tests,
// never registered in messaging.ts or the application before DEV acceptance.
export class DevEncryptedChat {
  private readonly lifetime = new AbortController();
  private readonly session: CandidateCommitSession;
  private readonly scope: PrivateChatScope;
  private key: CryptoKey | undefined;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(scope: PrivateChatScope, key: CryptoKey, private readonly store: StateStore,
    private readonly transport: DevCiphertextTransport, workers: MlsWorkerFactory) {
    this.scope = Object.freeze({ ...scope });
    scopeKey(this.scope);
    this.key = key;
    this.session = new CandidateCommitSession(this.scope, key, store, new MlsCandidateFactory(this.scope, workers));
  }

  close(): void { this.key = undefined; this.lifetime.abort(); this.session.close(); }

  binding(): PrivateChatScope { return this.scope; }

  private check(): CryptoKey {
    if (this.lifetime.signal.aborted || !this.key) throw new PrivateChatError('session');
    return this.key;
  }

  private async current(): Promise<CurrentPrivateChat> {
    this.check();
    const result = structuredClone(await this.transport.authorize(this.lifetime.signal));
    this.check();
    if (result.scope !== scopeKey(this.scope) || !Array.isArray(result.roster?.members) || result.roster.members.length < 2 || result.roster.members.length > 16) throw new PrivateChatError('scope');
    decimal(result.epoch); decimal(result.roster.revision);
    const owners = new Set<string>(); const devices = new Set<string>(); const keys = new Set<string>();
    for (const member of result.roster.members) {
      canonicalPrincipal(member.principal); boundedId(member.deviceId);
      const identity = JSON.stringify([member.principal, member.deviceId]);
      const key = JSON.stringify(member.signingKey);
      if (!Array.isArray(member.signingKey) || member.signingKey.length !== 32 || !member.signingKey.every(b => Number.isInteger(b) && b >= 0 && b <= 255) || devices.has(identity) || keys.has(key)) throw new PrivateChatError('scope');
      owners.add(member.principal); devices.add(identity); keys.add(key);
    }
    if (owners.size !== 2 || !devices.has(JSON.stringify([this.scope.principal, this.scope.deviceId]))) throw new PrivateChatError('scope');
    return result;
  }

  private bound(current: CurrentPrivateChat): (signal: AbortSignal) => Promise<void> {
    return async signal => {
      if (signal.aborted) throw new PrivateChatError('session');
      const fresh = await this.current();
      if (JSON.stringify(fresh) !== JSON.stringify(current)) throw new PrivateChatError('conflict');
    };
  }

  private async state(): Promise<MlsPayload> {
    const key = this.check();
    const record = await this.store.read(scopeKey(this.scope));
    this.check();
    if (!record) throw new PrivateChatError('storage');
    const bytes = await openState(this.scope, record.revision, key, record);
    try { this.check(); return readPayload(bytes); } finally { bytes.fill(0); }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.catch(() => undefined).then(() => { this.check(); return work(); });
    this.tail = next;
    return next;
  }

  initialize(snapshot: Uint8Array, history: readonly RetainedMessage[] = [], deliverySequence = '0'): Promise<void> {
    const copy = snapshot.slice();
    return this.serial(async () => {
      let payload: Uint8Array | undefined;
      try {
        await this.current();
        payload = pack({ version: 1, snapshot: copy, history: history.map(m => ({ ...m })), outbox: [], ...(deliverySequence === '0' ? {} : { deliverySequence }) } satisfies MlsPayload);
        await this.session.initialize(payload);
      } finally { copy.fill(0); payload?.fill(0); }
    });
  }

  send(body: string, messageId: string, sentAtMs: number): Promise<void> {
    boundedId(messageId);
    return this.serial(async () => {
      const current = await this.current();
      const before = await this.state();
      try {
        if (before.outbox.some(item => item.status === 'pending')) throw new PrivateChatError('delivery');
      } finally { before.snapshot.fill(0); }
      const header: MlsHeader = { conversation: conversationKey(this.scope), revision: current.roster.revision,
        epoch: current.epoch, senderPrincipal: this.scope.principal, senderDeviceId: this.scope.deviceId, messageId };
      const operation = pack({ kind: 'send', envelope: { header, ciphertext: new Uint8Array() }, roster: current.roster, body, sentAtMs });
      try { await this.session.commit(operation, this.bound(current), this.lifetime.signal); } finally { operation.fill(0); }
      const committed = await this.state();
      try {
        const item = committed.outbox.find(item => item.envelope.header.messageId === messageId);
        if (!item || item.status !== 'pending') throw new PrivateChatError('storage');
        await this.bound(current)(this.lifetime.signal);
        let receipt: CiphertextReceipt;
        try { receipt = await this.transport.send(structuredClone(item.envelope), this.lifetime.signal); }
        catch { throw new PrivateChatError('delivery'); }
        this.check();
        await this.acknowledge(item.envelope, receipt, current);
      } finally { committed.snapshot.fill(0); }
    });
  }

  private async acknowledge(envelope: MlsCiphertext, receipt: CiphertextReceipt, current: CurrentPrivateChat): Promise<void> {
    if (!receipt || !sameEnvelope(envelope, receipt.envelope)) throw new PrivateChatError('delivery');
    decimal(receipt.sequence);
    const operation = pack({ kind: 'acknowledge', messageId: envelope.header.messageId });
    try { await this.session.commit(operation, this.bound(current), this.lifetime.signal); } finally { operation.fill(0); }
  }

  // Unknown delivery/CAS outcomes only read back exact bytes; never re-encrypt,
  // regenerate an ID or automatically resend a pending record.
  reconcile(messageId: string): Promise<boolean> {
    boundedId(messageId);
    return this.serial(async () => {
      const current = await this.current();
      const state = await this.state();
      try {
        const item = state.outbox.find(item => item.envelope.header.messageId === messageId);
        if (!item) throw new PrivateChatError('storage');
        if (item.status === 'acknowledged') return true;
        const receipt = await this.transport.readExact(messageId, this.lifetime.signal);
        this.check();
        if (!receipt) return false;
        await this.acknowledge(item.envelope, receipt, current);
        return true;
      } finally { state.snapshot.fill(0); }
    });
  }

  receive(envelope: MlsCiphertext, sentAtMs: number): Promise<void> {
    const copy = structuredClone(envelope);
    return this.serial(async () => {
      const current = await this.current();
      if (copy.header.conversation !== conversationKey(this.scope) || copy.header.revision !== current.roster.revision || copy.header.epoch !== current.epoch) throw new PrivateChatError('scope');
      const operation = pack({ kind: 'receive', envelope: copy, roster: current.roster, sentAtMs });
      try { await this.session.commit(operation, this.bound(current), this.lifetime.signal); } finally { operation.fill(0); }
    });
  }

  // Persist the delivery cursor WITH each decrypted candidate. A failed save,
  // page read or revoked membership cannot advance it or lose unread ciphertext.
  sync(): Promise<number> {
    return this.serial(async () => {
      if (!this.transport.readPage) throw new PrivateChatError('held');
      const current = await this.current();
      const state = await this.state();
      let cursor = state.deliverySequence ?? '0';
      state.snapshot.fill(0);
      const page = await this.transport.readPage(cursor, 32, this.lifetime.signal);
      this.check();
      if (!Array.isArray(page.records) || page.records.length > 32) throw new PrivateChatError('scope');
      let received = 0;
      for (const receipt of page.records) {
        const envelope = structuredClone(receipt.envelope);
        if (decimal(receipt.sequence) !== decimal(cursor) + 1n || envelope.header.conversation !== conversationKey(this.scope) ||
            envelope.header.revision !== current.roster.revision || envelope.header.epoch !== current.epoch) throw new PrivateChatError('scope');
        const operation = pack({ kind: 'deliver', envelope, roster: current.roster, sentAtMs: receipt.sentAtMs, sequence: receipt.sequence });
        try { await this.session.commit(operation, this.bound(current), this.lifetime.signal); }
        finally { operation.fill(0); }
        cursor = receipt.sequence;
        received += 1;
      }
      if (page.nextSequence !== undefined && (page.records.length !== 32 || page.nextSequence !== cursor)) throw new PrivateChatError('scope');
      return received;
    });
  }

  pruneHistory(beforeMs: number): Promise<void> {
    return this.serial(async () => {
      const current = await this.current();
      const operation = pack({ kind: 'prune', beforeMs });
      try { await this.session.commit(operation, this.bound(current), this.lifetime.signal); }
      finally { operation.fill(0); }
    });
  }

  history(): Promise<readonly RetainedMessage[]> {
    return this.serial(async () => {
      const current = await this.current();
      const state = await this.state();
      try { await this.bound(current)(this.lifetime.signal); return Object.freeze(state.history.map(message => Object.freeze({ ...message }))); }
      finally { state.snapshot.fill(0); }
    });
  }

  // Screen reads are fresh-authorized and never mistake a sealed but unconfirmed
  // outgoing record for successful delivery, including after a page reload.
  view(): Promise<readonly PrivateChatViewMessage[]> {
    return this.serial(async () => {
      const current = await this.current();
      const state = await this.state();
      try {
        await this.bound(current)(this.lifetime.signal);
        return Object.freeze(state.history.map(message => Object.freeze({ ...message,
          delivery: state.outbox.some(item => item.envelope.header.messageId === message.id && item.status === 'pending')
            ? 'unconfirmed' as const : 'confirmed' as const,
        })));
      } finally { state.snapshot.fill(0); }
    });
  }
}