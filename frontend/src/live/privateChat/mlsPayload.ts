import { boundedId, canonicalPrincipal, decimal, PrivateChatError } from './scope';
import { MAX_DEVICE_STATE_BYTES } from './sealedState';
import type { RetainedMessage } from './historyRecovery';
import type { MlsCiphertext, MlsRoster } from './workerProtocol';

export type StoredOutbox = Readonly<{ envelope: MlsCiphertext; status: 'pending' | 'acknowledged' }>;
export type MlsPayload = { version: 1; snapshot: Uint8Array; history: RetainedMessage[]; outbox: StoredOutbox[]; deliverySequence?: string };
export type MlsMutation =
  | { kind: 'send'; envelope: MlsCiphertext; roster: MlsRoster; body: string; sentAtMs: number }
  | { kind: 'receive'; envelope: MlsCiphertext; roster: MlsRoster; sentAtMs: number }
  | { kind: 'deliver'; envelope: MlsCiphertext; roster: MlsRoster; sentAtMs: number; sequence: string }
  | { kind: 'acknowledge'; messageId: string }
  | { kind: 'prune'; beforeMs: number };

export function pack(value: unknown): Uint8Array {
  const result = new TextEncoder().encode(JSON.stringify(value, (_key, v) =>
    ArrayBuffer.isView(v) && Object.prototype.toString.call(v) === '[object Uint8Array]' ? { bytes: Array.from(v as Uint8Array) } : v));
  if (result.length > MAX_DEVICE_STATE_BYTES) throw new PrivateChatError('storage');
  return result;
}

export function unpack<T>(bytes: Uint8Array): T {
  if (bytes.length > MAX_DEVICE_STATE_BYTES) throw new PrivateChatError('storage');
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (_key, value) => {
      if (value && typeof value === 'object' && Object.keys(value).length === 1 && Array.isArray(value.bytes)) {
        if (!value.bytes.every((b: unknown) => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255)) throw new Error();
        return new Uint8Array(value.bytes);
      }
      return value;
    });
  } catch { throw new PrivateChatError('storage'); }
}

export function readPayload(bytes: Uint8Array): MlsPayload {
  const p = unpack<MlsPayload>(bytes);
  const fields = p && Object.keys(p).sort().join(',');
  if (!p || !['history,outbox,snapshot,version', 'deliverySequence,history,outbox,snapshot,version'].includes(fields) || p.version !== 1 ||
      !(p.snapshot instanceof Uint8Array) || !Array.isArray(p.history) || p.history.length > 256 ||
      !Array.isArray(p.outbox) || p.outbox.length > 256) throw new PrivateChatError('storage');
  if (p.deliverySequence !== undefined) decimal(p.deliverySequence);
  const ids = new Set<string>();
  for (const message of p.history) {
    boundedId(message.id); canonicalPrincipal(message.author);
    if (ids.has(message.id) || typeof message.body !== 'string' || new TextEncoder().encode(message.body).length > 16 * 1024 ||
        !Number.isSafeInteger(message.sentAtMs) || message.sentAtMs < 0 || Object.keys(message).sort().join(',') !== 'author,body,id,sentAtMs') throw new PrivateChatError('storage');
    ids.add(message.id);
  }
  const outboxIds = new Set<string>();
  for (const item of p.outbox) {
    if (!item || !['pending', 'acknowledged'].includes(item.status) || Object.keys(item).sort().join(',') !== 'envelope,status' ||
        !(item.envelope?.ciphertext instanceof Uint8Array) || item.envelope.ciphertext.length < 16 || item.envelope.ciphertext.length > 64 * 1024) throw new PrivateChatError('storage');
    const id = boundedId(item.envelope.header.messageId);
    if (outboxIds.has(id) || !ids.has(id)) throw new PrivateChatError('storage');
    outboxIds.add(id);
  }
  return p;
}