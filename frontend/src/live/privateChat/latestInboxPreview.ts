import type { EncryptedPreview } from "./encryptedPreviewMemory";

/** Confirmed history only; an in-flight outgoing message is not a saved preview. */
export function lastConfirmedEncryptedPreview(messages: readonly { body: string; sentAtMs: number; author: string; delivery: 'confirmed' | 'unconfirmed' }[]): EncryptedPreview | undefined {
  const confirmed = messages.filter(message => message.delivery === 'confirmed');
  const last = confirmed[confirmed.length - 1];
  return last ? { text: last.body, sentAtMs: last.sentAtMs, authorId: last.author } : undefined;
}

/** Canister metadata stays separate from in-memory decrypted text. */
export function encryptedInboxPreviewMetadata(at: number, count: number) {
  return {
    text: "",
    image_url: null,
    created_at: new Date(at).toISOString(),
    author_id: null,
    encrypted_message_count: count,
    encrypted_preview_loading: true,
  };
}
