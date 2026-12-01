import type { Identity } from '@icp-sdk/core/agent';
import { Principal } from '@icp-sdk/core/principal';
import type { _SERVICE } from '../../lab/bindings/messaging_domain/declarations/messaging_domain.did.js';
import type { IcpTargetConfig } from '../targetRegistry';
import type { CiphertextReceipt, CurrentPrivateChat, DevCiphertextTransport, DeliveredCiphertext, CiphertextPage } from './devEncryptedChat';
import { boundedId, canonicalPrincipal, conversationKey, decimal, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';
import type { MlsCiphertext } from './workerProtocol';

type TransportMethod = 'read_private_chat_state' | 'send_private_chat_ciphertext' |
  'read_private_chat_ciphertext' | 'read_private_chat_ciphertext_page';
type Service = {
  [Method in 'read_private_chat_history_state' | 'read_private_chat_history_page']?: (...args: Parameters<_SERVICE[Method]>) => ReturnType<_SERVICE[Method]>;
} & {
  [Method in TransportMethod]: (...args: Parameters<_SERVICE[Method]>) => ReturnType<_SERVICE[Method]>;
};
type Session = Extract<Awaited<ReturnType<Service['read_private_chat_state']>>, { Ok: unknown }>['Ok'];
type Receipt = Extract<Awaited<ReturnType<Service['send_private_chat_ciphertext']>>, { Ok: unknown }>['Ok'];
type Envelope = Parameters<Service['send_private_chat_ciphertext']>[1];
const MAX_WIRE = 20_480;
const MAX_PAGE = 32;

function ok<T>(result: { Ok: T } | { Err: string }): T {
  if ('Ok' in result) return result.Ok;
  // Raw authority refusals are never presented as UI text or converted to empty pages.
  console.warn('[private-chat] ciphertext service refused:', result.Err);
  throw new PrivateChatError(/device revoked/i.test(result.Err) ? 'peerChanged' : 'delivery');
}
function unsigned(value: bigint): string { const text = value.toString(); decimal(text); return text; }
function blob(value: Uint8Array | number[]): Uint8Array {
  const array = Array.from(value);
  if (!array.every(b => Number.isInteger(b) && b >= 0 && b <= 255)) throw new PrivateChatError('scope');
  return new Uint8Array(array);
}

// Typed adapter to real additive consensus endpoints. It is not registered in
// ordinary messaging; the server's immutable hold still refuses live traffic.
export class CanisterCiphertextTransport implements DevCiphertextTransport {
  private readonly scope: PrivateChatScope;
  constructor(scope: PrivateChatScope, private readonly service: Service, private readonly timeoutMs = 30_000, private readonly historical = false) {
    this.scope = Object.freeze({ ...scope }); scopeKey(this.scope);
  }
  private async call<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) throw new PrivateChatError('session');
    // Timeout/abort only stops waiting: an update may have committed. Never retry.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel = () => {};
    try {
      return await new Promise<T>((resolve, reject) => {
        cancel = () => reject(new PrivateChatError('session'));
        signal.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => reject(new PrivateChatError('delivery')), this.timeoutMs);
        run().then(value => signal.aborted ? reject(new PrivateChatError('session')) : resolve(value),
          error => reject(error instanceof PrivateChatError ? error : new PrivateChatError(/device revoked/i.test(String((error as Error)?.message)) ? 'peerChanged' : 'delivery')));
      });
    } finally { clearTimeout(timer); signal.removeEventListener('abort', cancel); }
  }
  private validateState(state: Session): CurrentPrivateChat {
    if (state.conversation_id !== this.scope.conversationId || state.members.length < 2 || state.members.length > 6 || state.records.length !== 0 ||
        state.accepted.length !== 2 || state.welcome.length !== 1 || blob(state.welcome[0]).length === 0) throw new PrivateChatError('scope');
    const members = state.members.map(member => {
      const principal = canonicalPrincipal(member.owner.toText());
      const deviceId = boundedId(member.device_id);
      const signingKey = Array.from(blob(member.signing_key));
      unsigned(member.registry_revision);
      if (signingKey.length !== 32 || !state.accepted.some(owner => owner.toText() === principal)) throw new PrivateChatError('scope');
      return { principal, deviceId, signingKey };
    });
    if (new Set(members.map(m => m.principal)).size !== 2 || new Set(members.map(m => JSON.stringify([m.principal, m.deviceId]))).size !== members.length ||
        new Set(members.map(m => JSON.stringify(m.signingKey))).size !== members.length ||
        !members.some(m => m.principal === this.scope.principal && m.deviceId === this.scope.deviceId)) throw new PrivateChatError('scope');
    if (unsigned(state.revision) !== (this.scope.generation ?? '1')) throw new PrivateChatError('peerChanged');
    return { scope: scopeKey(this.scope), epoch: unsigned(state.epoch), roster: { revision: unsigned(state.revision), members } };
  }
  authorize(signal: AbortSignal): Promise<CurrentPrivateChat> {
    return this.call(async () => {
      const method = this.service.read_private_chat_history_state;
      if (this.historical && !method) throw new PrivateChatError('held');
      const result = this.historical && method ? await method(this.scope.conversationId, this.scope.deviceId, decimal(this.scope.generation ?? '1'))
        : await this.service.read_private_chat_state(this.scope.conversationId, this.scope.deviceId);
      return this.validateState(ok(result));
    }, signal);
  }
  private toWire(envelope: MlsCiphertext): Envelope {
    const h = envelope.header;
    if (Object.keys(envelope).sort().join(',') !== 'ciphertext,header' ||
        Object.keys(h).sort().join(',') !== 'conversation,epoch,messageId,revision,senderDeviceId,senderPrincipal' ||
        h.conversation !== conversationKey(this.scope) || h.senderPrincipal !== this.scope.principal || h.senderDeviceId !== this.scope.deviceId ||
        envelope.ciphertext.length === 0 || envelope.ciphertext.length > MAX_WIRE) throw new PrivateChatError('scope');
    return { header: { conversation: h.conversation, revision: decimal(h.revision), epoch: decimal(h.epoch),
      sender: Principal.fromText(canonicalPrincipal(h.senderPrincipal)), sender_device_id: boundedId(h.senderDeviceId), message_id: boundedId(h.messageId) },
      ciphertext: blob(envelope.ciphertext) };
  }
  private fromWire(record: Receipt): DeliveredCiphertext {
    const h = record.envelope.header;
    const ciphertext = blob(record.envelope.ciphertext);
    if (h.conversation !== conversationKey(this.scope) || ciphertext.length === 0 || ciphertext.length > MAX_WIRE ||
        record.created_at_ms < 0n || record.created_at_ms > BigInt(Number.MAX_SAFE_INTEGER) || record.sequence === 0n) throw new PrivateChatError('scope');
    return { envelope: { header: { conversation: h.conversation, revision: unsigned(h.revision), epoch: unsigned(h.epoch),
      senderPrincipal: canonicalPrincipal(h.sender.toText()), senderDeviceId: boundedId(h.sender_device_id), messageId: boundedId(h.message_id) }, ciphertext },
      sequence: unsigned(record.sequence), sentAtMs: Number(record.created_at_ms) };
  }
  async send(envelope: MlsCiphertext, signal: AbortSignal): Promise<CiphertextReceipt> {
    if (this.historical) throw new PrivateChatError('held');
    const wire = this.toWire(envelope);
    return this.call(async () => this.fromWire(ok(await this.service.send_private_chat_ciphertext(this.scope.conversationId, wire))), signal);
  }
  async readExact(messageId: string, signal: AbortSignal): Promise<CiphertextReceipt | undefined> {
    boundedId(messageId);
    if (this.historical) return undefined; // historical sync still checks exact own echoes
    return this.call(async () => {
      const record = ok(await this.service.read_private_chat_ciphertext(this.scope.conversationId, this.scope.deviceId, messageId));
      if (record.length === 0) return undefined;
      if (record.length !== 1) throw new PrivateChatError('scope');
      const receipt = this.fromWire(record[0]);
      if (receipt.envelope.header.messageId !== messageId) throw new PrivateChatError('scope');
      return receipt;
    }, signal);
  }
  async readPage(afterSequence: string, limit: number, signal: AbortSignal): Promise<CiphertextPage> {
    const after = decimal(afterSequence);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) throw new PrivateChatError('scope');
    return this.call(async () => {
      const method = this.service.read_private_chat_history_page;
      if (this.historical && !method) throw new PrivateChatError('held');
      const page = ok(this.historical && method
        ? await method(this.scope.conversationId, this.scope.deviceId, decimal(this.scope.generation ?? '1'), after, BigInt(limit))
        : await this.service.read_private_chat_ciphertext_page(this.scope.conversationId, this.scope.deviceId, after, BigInt(limit)));
      if (page.records.length > limit || page.next_sequence.length > 1) throw new PrivateChatError('scope');
      const records = page.records.map(r => this.fromWire(r));
      let previous = after;
      const ids = new Set<string>();
      for (const r of records) {
        const sequence = decimal(r.sequence);
        if (sequence <= previous || ids.has(r.envelope.header.messageId)) throw new PrivateChatError('scope');
        ids.add(r.envelope.header.messageId); previous = sequence;
      }
      const nextSequence = page.next_sequence.length === 1 ? unsigned(page.next_sequence[0]) : undefined;
      if (nextSequence && (records.length !== limit || decimal(nextSequence) !== previous)) throw new PrivateChatError('scope');
      return { records, nextSequence };
    }, signal);
  }
}

export async function connectDevCiphertextTransport(scope: PrivateChatScope, target: IcpTargetConfig, identity: Identity): Promise<CanisterCiphertextTransport> {
  scopeKey(scope);
  if (target.provider !== 'icp' || target.networkKind !== 'cloud_engine' || target.deploymentClass !== 'cloud_engine' || target.status === 'disabled' ||
      target.host !== scope.host || target.canisterIds.identity_access !== scope.identityCanister ||
      target.canisterIds.messaging_domain !== scope.messagingCanister || identity.getPrincipal().toText() !== scope.principal) throw new PrivateChatError('scope');
  const { connectLiveMessagingDomain } = await import('../domains');
  const connection = await connectLiveMessagingDomain(target, identity);
  if (connection.canisterId.toText() !== scope.messagingCanister) throw new PrivateChatError('scope');
  return new CanisterCiphertextTransport(scope, connection.actor);
}
