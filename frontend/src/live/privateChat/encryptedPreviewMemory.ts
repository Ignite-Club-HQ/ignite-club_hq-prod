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

export function clearEncryptedPreviews(): void { previews.clear(); owner = undefined; threads.clear(); threadOwner = undefined; }

/** Last decrypted thread seen this session (memory only), shown while the chat re-secures. */
type ThreadMessage = Readonly<{ id: string; body: string; sentAtMs: number; author: string; delivery: 'confirmed' | 'unconfirmed' }>;
const threads = new Map<string, readonly ThreadMessage[]>();
let threadOwner: string | undefined;
export function rememberEncryptedThread(userId: string, conversationId: string, messages: readonly ThreadMessage[]): void {
  if (threadOwner !== userId) { threads.clear(); threadOwner = userId; }
  if (!messages.length) return;
  threads.set(conversationId, messages.slice(-200));
  for (const listener of threadListeners) { try { listener(conversationId); } catch { /* local */ } }
}
const threadListeners = new Set<(conversationId: string) => void>();
/** Lets an open chat show a thread the background setup just decrypted. */
export function subscribeEncryptedThreads(listener: (conversationId: string) => void): () => void { threadListeners.add(listener); return () => { threadListeners.delete(listener); }; }
export function readEncryptedThread(conversationId: string | undefined): readonly ThreadMessage[] {
  return conversationId ? threads.get(conversationId) ?? [] : [];
}
