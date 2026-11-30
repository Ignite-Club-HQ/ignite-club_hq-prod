/**
 * Memory-only last-message previews for encrypted DMs, decrypted on this device.
 * Never written to disk (no plaintext cache); scoped to the signed-in account and
 * lost on reload or account change. Why: the server only holds ciphertext.
 */
export type EncryptedPreview = Readonly<{ text: string; sentAtMs: number; authorId: string }>;
let owner: string | undefined;
const previews = new Map<string, EncryptedPreview>();

export function rememberEncryptedPreview(userId: string, conversationId: string, preview: EncryptedPreview): void {
  if (owner !== userId) { previews.clear(); owner = userId; }
  const prev = previews.get(conversationId);
  if (prev && prev.sentAtMs > preview.sentAtMs) return;
  previews.set(conversationId, preview);
}

export function readEncryptedPreview(userId: string, conversationId: string): EncryptedPreview | undefined {
  return owner === userId ? previews.get(conversationId) : undefined;
}

export function clearEncryptedPreviews(): void { previews.clear(); owner = undefined; }
