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

export function clearEncryptedPreviews(): void {
  previews.clear();
  owner = undefined;
  pendingSends.clear();
  pendingNotify();
}

export function clearEncryptedPreview(userId: string, conversationId: string): void {
  if (owner === userId) previews.delete(conversationId);
}

export function clearEncryptedThread(userId: string, conversationId: string): void {
  clearEncryptedPreview(userId, conversationId);
  pendingSends.delete(pendingKey(userId, conversationId));
  pendingNotify();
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
  const messages = pendingSends.get(k) ?? [];
  pendingSends.set(k, [...messages.filter(message => message.id !== item.id), item]);
  pendingNotify();
}
export function failPendingEncryptedSend(userId: string, conversationId: string, id: string): void {
  const k = pendingKey(userId, conversationId);
  const messages = pendingSends.get(k);
  if (!messages?.some(message => message.id === id)) return;
  pendingSends.set(k, messages.map(message => message.id === id ? { ...message, status: "failed" } : message));
  pendingNotify();
}

export function dropPendingEncryptedSend(userId: string, conversationId: string, id: string): void {
  const k = pendingKey(userId, conversationId);
  const next = (pendingSends.get(k) ?? []).filter(x => x.id !== id);
  if (next.length) pendingSends.set(k, next); else pendingSends.delete(k);
  pendingNotify();
}
