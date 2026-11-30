import { boundedId, bytes, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';

export type RetainedMessage = Readonly<{ id: string; author: string; sentAtMs: number; body: string }>;
export type HistoryBackup = Readonly<{ version: 1; scope: string; salt: Uint8Array; nonce: Uint8Array; ciphertext: Uint8Array }>;
const MAX_BYTES = 4 * 1024 * 1024;

export function newPersonalRecoverySecret(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

function historyBytes(messages: readonly RetainedMessage[]): Uint8Array {
  if (!Array.isArray(messages) || messages.length > 256) throw new PrivateChatError('recovery');
  const checked = messages.map(message => {
    if (!message || Object.keys(message).sort().join(',') !== 'author,body,id,sentAtMs' ||
        typeof message.author !== 'string' || message.author.length > 128 ||
        !Number.isSafeInteger(message.sentAtMs) || message.sentAtMs < 0 ||
        typeof message.body !== 'string' || new TextEncoder().encode(message.body).length > 16 * 1024) {
      throw new PrivateChatError('recovery');
    }
    return { id: boundedId(message.id), author: message.author, sentAtMs: message.sentAtMs, body: message.body };
  });
  const encoded = new TextEncoder().encode(JSON.stringify({ version: 1, messages: checked }));
  if (encoded.length > MAX_BYTES) throw new PrivateChatError('recovery');
  return encoded;
}

async function key(secret: Uint8Array, salt: Uint8Array, scope: string): Promise<CryptoKey> {
  if (secret.length !== 32 || salt.length !== 16) throw new PrivateChatError('recovery');
  const base = await crypto.subtle.importKey('raw', bytes(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: bytes(salt),
    info: bytes(new TextEncoder().encode(JSON.stringify(['ignite-private-history-recovery', 1, scope]))) },
  base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// Accepts retained history only. Signing keys, protocol state, roster, epoch and
// outbox are deliberately unrepresentable; no import into CandidateCommitSession.
export async function sealHistoryBackup(scope: PrivateChatScope, messages: readonly RetainedMessage[], secret: Uint8Array): Promise<HistoryBackup> {
  const boundScope = scopeKey(scope);
  const plaintext = historyBytes(messages);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  try {
    const derived = await key(secret, salt, boundScope);
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bytes(nonce),
      additionalData: bytes(new TextEncoder().encode(boundScope)), tagLength: 128 }, derived, bytes(plaintext)));
    return { version: 1, scope: boundScope, salt, nonce, ciphertext };
  } finally { plaintext.fill(0); }
}

export async function recoverRetainedHistory(scope: PrivateChatScope, backup: HistoryBackup, secret: Uint8Array): Promise<readonly RetainedMessage[]> {
  const boundScope = scopeKey(scope);
  if (backup.version !== 1 || backup.scope !== boundScope || backup.nonce?.length !== 12 ||
      backup.salt?.length !== 16 || backup.ciphertext?.length < 16 || backup.ciphertext?.length > MAX_BYTES + 16) {
    throw new PrivateChatError('recovery');
  }
  let plaintext: Uint8Array | undefined;
  try {
    const derived = await key(secret, backup.salt, boundScope);
    plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(backup.nonce),
      additionalData: bytes(new TextEncoder().encode(boundScope)), tagLength: 128 }, derived, bytes(backup.ciphertext)));
    const decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
    if (decoded.version !== 1 || Object.keys(decoded).sort().join(',') !== 'messages,version') throw new PrivateChatError('recovery');
    const checked = historyBytes(decoded.messages);
    checked.fill(0);
    return Object.freeze(decoded.messages.map((message: RetainedMessage) => Object.freeze({ ...message })));
  } catch { throw new PrivateChatError('recovery'); }
  finally { plaintext?.fill(0); }
}