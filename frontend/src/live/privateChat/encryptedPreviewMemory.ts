import { clearRestoredThread, clearRestoredThreads } from './chatBackup';
import { readDmDeletionCutoff } from './deletionCutoffs';
/**
 * Memory-only last-message previews for encrypted DMs, decrypted on this device.
 * Never written to disk (no plaintext cache); scoped to the signed-in account and
 * lost on reload or account change. Why: the server only holds ciphertext.
 */
export type EncryptedPreview = Readonly<{ text: string; sentAtMs: number; authorId: string; count?: number }>;
type Listener = (userId: string, conversationId: string, preview: EncryptedPreview) => void;
const listeners = new Set<Listener>();
/** Lets the open Messages list patch its rows the moment a preview is decrypted. */
export function subscribeEncryptedPreviews(listener: Listener): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
let owner: string | undefined;
const previews = new Map<string, EncryptedPreview>();

export function rememberEncryptedPreview(userId: string, conversationId: string, preview: EncryptedPreview): void {
  const cutoff = readDmDeletionCutoff(userId, conversationId);
  if (cutoff !== undefined && preview.sentAtMs <= cutoff) return;
  if (owner !== userId) { previews.clear(); owner = userId; }
  const prev = previews.get(conversationId);
  if (prev && prev.sentAtMs > preview.sentAtMs) return;
  if (prev && prev.sentAtMs === preview.sentAtMs && prev.text === preview.text && prev.count === preview.count) return;
  previews.set(conversationId, preview);
  for (const listener of listeners) { try { listener(userId, conversationId, preview); } catch { /* listener errors stay local */ } }
}

export function readEncryptedPreview(userId: string, conversationId: string): EncryptedPreview | undefined {
  return owner === userId ? previews.get(conversationId) : undefined;
}

export function clearEncryptedPreviews(): void { clearRestoredThreads(); void import('./autoBackup').then(m => m.resetAutoBackup()).catch(() => undefined); previews.clear(); owner = undefined; pendingSends.clear(); pendingNotify(); threads.clear(); threadOwner = undefined; }

/** Last decrypted thread seen this session (memory only), shown while the chat re-secures. */
type ThreadMessage = Readonly<{ id: string; body: string; sentAtMs: number; author: string; delivery: 'confirmed' | 'unconfirmed' }>;
const threads = new Map<string, readonly ThreadMessage[]>();
let threadOwner: string | undefined;
export function rememberEncryptedThread(userId: string, conversationId: string, messages: readonly ThreadMessage[]): void {
  if (threadOwner !== userId) { threads.clear(); threadOwner = userId; }
  const cutoff = readDmDeletionCutoff(userId, conversationId);
  const visible = cutoff === undefined ? messages : messages.filter(message => message.sentAtMs > cutoff);
  if (!visible.length) { threads.delete(conversationId); return; }
  threads.set(conversationId, visible.slice(-200));
  void import('./autoBackup').then(m => m.noteThreadChanged(userId)).catch(() => undefined);
  for (const listener of threadListeners) { try { listener(conversationId); } catch { /* local */ } }
}
const threadListeners = new Set<(conversationId: string) => void>();
/** Lets an open chat show a thread the background setup just decrypted. */
export function subscribeEncryptedThreads(listener: (conversationId: string) => void): () => void { threadListeners.add(listener); return () => { threadListeners.delete(listener); }; }
export function clearEncryptedThread(userId: string, conversationId: string): void {
  if (owner === userId) previews.delete(conversationId);
  if (threadOwner === userId) threads.delete(conversationId);
  pendingSends.delete(pendingKey(userId, conversationId));
  clearRestoredThread(userId, conversationId);
  pendingNotify();
  for (const listener of threadListeners) { try { listener(conversationId); } catch { /* local */ } }
  void import('./autoBackup').then(m => m.noteThreadChanged(userId)).catch(() => undefined);
}

export function readEncryptedThread(conversationId: string | undefined): readonly ThreadMessage[] {
  return conversationId ? threads.get(conversationId) ?? [] : [];
}

/** Every decrypted thread this session, for the encrypted backup. */
export function listEncryptedThreads(userId: string): Readonly<Record<string, readonly ThreadMessage[]>> {
  return threadOwner === userId ? Object.fromEntries(threads) : {};
}

/** Encrypted sends still in flight (memory only), so leaving and reopening a chat keeps showing them as sending. */
export type PendingEncryptedSend = Readonly<{ id: string; body: string; sentAtMs: number; status: 'sending' | 'failed' }>;
const EMPTY_PENDING: readonly PendingEncryptedSend[] = Object.freeze([]);
const pendingSends = new Map<string, readonly PendingEncryptedSend[]>();
const pendingListeners = new Set<() => void>();
const pendingNotify = () => { for (const l of pendingListeners) { try { l(); } catch { /* local */ } } };
const pendingKey = (userId: string | undefined, conversationId: string | undefined) => `${userId ?? ''}\u001f${conversationId ?? ''}`;
export function subscribePendingEncryptedSends(listener: () => void): () => void { pendingListeners.add(listener); return () => { pendingListeners.delete(listener); }; }
export function readPendingEncryptedSends(userId: string | undefined, conversationId: string | undefined): readonly PendingEncryptedSend[] {
  return pendingSends.get(pendingKey(userId, conversationId)) ?? EMPTY_PENDING;
}
export function addPendingEncryptedSend(userId: string, conversationId: string, item: PendingEncryptedSend): void {
  const k = pendingKey(userId, conversationId);
  pendingSends.set(k, [...(pendingSends.get(k) ?? []), item]); pendingNotify();
}
export function dropPendingEncryptedSend(userId: string, conversationId: string, id: string): void {
  const k = pendingKey(userId, conversationId);
  const next = (pendingSends.get(k) ?? []).filter(x => x.id !== id);
  if (next.length) pendingSends.set(k, next); else pendingSends.delete(k);
  pendingNotify();
}
