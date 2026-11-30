import { bytes, PrivateChatError } from './scope';
import type { RetainedMessage } from './historyRecovery';

/**
 * Optional encrypted chat backup, unlocked ONLY by the member's personal
 * recovery key (64 characters, shown once). No admin or server copy of the key
 * exists; the backup file holds ciphertext bound to this account. It restores
 * readable history only — never device keys or chat-protocol state.
 */
export type BackupThreads = Readonly<Record<string, readonly RetainedMessage[]>>;
const MAX_BYTES = 16 * 1024 * 1024;
const FORMAT = 'ignite-encrypted-chat-backup';
const te = new TextEncoder();

const b64 = (v: Uint8Array) => btoa(String.fromCharCode(...v));
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export function newRecoveryKey(): string {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(raw, b => b.toString(16).padStart(2, '0')).join('').match(/.{4}/g)!.join(' ');
}

export function parseRecoveryKey(text: string): Uint8Array {
  const hex = text.toLowerCase().replace(/[\s-]/g, '');
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new PrivateChatError('recovery');
  return Uint8Array.from(hex.match(/.{2}/g)!, h => parseInt(h, 16));
}

async function deriveKey(secret: Uint8Array, salt: Uint8Array, account: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', bytes(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: bytes(salt), info: bytes(te.encode(JSON.stringify([FORMAT, 1, account]))) },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function checkThreads(value: unknown): BackupThreads {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PrivateChatError('recovery');
  const out: Record<string, RetainedMessage[]> = {};
  for (const [id, list] of Object.entries(value as Record<string, unknown>)) {
    if (typeof id !== 'string' || id.length > 128 || !Array.isArray(list)) throw new PrivateChatError('recovery');
    out[id] = list.map(m => {
      if (!m || typeof m.id !== 'string' || typeof m.author !== 'string' || typeof m.body !== 'string' || !Number.isSafeInteger(m.sentAtMs)) throw new PrivateChatError('recovery');
      return Object.freeze({ id: m.id, author: m.author, body: m.body, sentAtMs: m.sentAtMs });
    });
  }
  return Object.freeze(out);
}

/** Seals every thread into one account-bound backup file (JSON text). */
export async function sealChatBackup(account: string, threads: BackupThreads, recoveryKey: string, now = Date.now()): Promise<string> {
  const secret = parseRecoveryKey(recoveryKey);
  const plain = te.encode(JSON.stringify(checkThreads(threads)));
  if (plain.length > MAX_BYTES) throw new PrivateChatError('recovery');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  try {
    const key = await deriveKey(secret, salt, account);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bytes(nonce), additionalData: bytes(te.encode(account)) }, key, bytes(plain)));
    return JSON.stringify({ format: FORMAT, version: 1, account, createdAtMs: now, salt: b64(salt), nonce: b64(nonce), ciphertext: b64(ct) });
  } finally { plain.fill(0); secret.fill(0); }
}

/** Opens a backup for this account. Wrong key, wrong account or a changed file all fail the same way. */
export async function openChatBackup(account: string, fileText: string, recoveryKey: string): Promise<BackupThreads> {
  const secret = parseRecoveryKey(recoveryKey);
  const fail = () => new PrivateChatError('recovery');
  try {
    const f = JSON.parse(fileText);
    if (f?.format !== FORMAT || f.version !== 1 || f.account !== account) throw fail();
    const key = await deriveKey(secret, unb64(f.salt), account);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(unb64(f.nonce)), additionalData: bytes(te.encode(account)) }, key, bytes(unb64(f.ciphertext))));
    try { return checkThreads(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain))); } finally { plain.fill(0); }
  } catch { throw fail(); } finally { secret.fill(0); }
}

/** Restored history, memory only (never written to disk unencrypted). */
let restoredOwner: string | undefined;
const restored = new Map<string, readonly RetainedMessage[]>();
const listeners = new Set<() => void>();
const NONE: readonly RetainedMessage[] = Object.freeze([]);
export function setRestoredThreads(account: string, threads: BackupThreads): number {
  if (restoredOwner !== account) { restored.clear(); restoredOwner = account; }
  let count = 0;
  for (const [id, list] of Object.entries(threads)) { restored.set(id, list); count += list.length; }
  for (const l of listeners) { try { l(); } catch { /* local */ } }
  return count;
}
export function readRestoredThread(account: string | undefined, conversationId: string | undefined): readonly RetainedMessage[] {
  return account && account === restoredOwner && conversationId ? restored.get(conversationId) ?? NONE : NONE;
}
export function readAllRestored(account: string): BackupThreads { return account === restoredOwner ? Object.fromEntries(restored) : {}; }
export function subscribeRestoredThreads(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }
export function clearRestoredThread(account: string, conversationId: string): void {
  if (restoredOwner !== account) return;
  restored.delete(conversationId);
  for (const l of listeners) { try { l(); } catch { /* local */ } }
}
export function clearRestoredThreads(): void { restored.clear(); restoredOwner = undefined; }

/** Merge restored history under live messages, dropping duplicates (same id, or same author/text/time). */
export function mergeRestored<T extends { id: string; author: string; body: string; sentAtMs: number }>(live: readonly T[], old: readonly RetainedMessage[], mark: (m: RetainedMessage) => T): T[] {
  if (!old.length) return live as T[];
  const seen = new Set(live.flatMap(m => [m.id, `${m.author}|${m.sentAtMs}|${m.body}`]));
  const extra = old.filter(m => !seen.has(m.id) && !seen.has(`${m.author}|${m.sentAtMs}|${m.body}`)).map(mark);
  return [...extra, ...live].sort((a, b) => a.sentAtMs - b.sentAtMs);
}

const keyName = (account: string) => `ignite_chat_backup_key_${account}`;
/** The key stays on this device only so later backups need no re-entry; swept on sign-out with other ignite_ caches. */
export function readSavedRecoveryKey(account: string): string | undefined { try { return localStorage.getItem(keyName(account)) ?? undefined; } catch { return undefined; } }
export function saveRecoveryKey(account: string, key: string): void { parseRecoveryKey(key); localStorage.setItem(keyName(account), key); }
