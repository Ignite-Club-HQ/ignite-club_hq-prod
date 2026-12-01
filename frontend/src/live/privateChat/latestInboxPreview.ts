import type { FeatureBackendContext } from "../featureRouter";
import { capturePrivateProfileSession } from "../privateProfileSession";
import { encryptedDmMailbox, readEncryptedPreview, rememberEncryptedPreview, type EncryptedPreview } from './encryptedPreviewMemory';

/** Confirmed history only; an in-flight outgoing message is not a saved preview. */
export function lastConfirmedEncryptedPreview(messages: readonly { body: string; sentAtMs: number; author: string; delivery: 'confirmed' | 'unconfirmed' }[]): EncryptedPreview | undefined {
  const confirmed = messages.filter(message => message.delivery === 'confirmed');
  const last = confirmed[confirmed.length - 1];
  return last ? { text: last.body, sentAtMs: last.sentAtMs, authorId: last.author, count: undefined } : undefined;
}

export function encryptedInboxPreviewState(preview: EncryptedPreview | undefined, at: number, count: number) {
  return { text: preview?.text ?? '', image_url: null, created_at: new Date(preview?.sentAtMs ?? at).toISOString(),
    author_id: preview?.authorId ?? null, encrypted_message_count: count,
    encrypted_preview_loading: !preview || !previewCoversActivity(preview, at, count) };
}

const refreshing = new Map<string, Promise<EncryptedPreview | undefined>>();

/** Reuse the normal participant-only session, without moving its read frontier. */
export async function latestEncryptedInboxPreview(ctx: FeatureBackendContext, userId: string, conversationId: string, at: number, count: number): Promise<EncryptedPreview | undefined> {
  const mailbox = encryptedDmMailbox(ctx.target, userId);
  const saved = readEncryptedPreview(mailbox, conversationId);
  if (saved && previewCoversActivity(saved, at, count)) return saved;
  const key = JSON.stringify([mailbox, conversationId]);
  let work = refreshing.get(key);
  if (!work) {
    work = refreshEncryptedInboxPreview(ctx, userId, mailbox, conversationId, count);
    refreshing.set(key, work);
    void work.finally(() => { if (refreshing.get(key) === work) refreshing.delete(key); }).catch(() => undefined);
  }
  return work;
}

function previewCoversActivity(preview: EncryptedPreview, at: number, count: number): boolean {
  return preview.sentAtMs > at || (preview.sentAtMs === at && preview.count === count);
}

async function refreshEncryptedInboxPreview(ctx: FeatureBackendContext, userId: string, mailbox: string, conversationId: string, count: number): Promise<EncryptedPreview | undefined> {
  const requireCurrentSession = capturePrivateProfileSession();
  const { readEncryptedDmPreview } = await import("./automaticSetup");
  requireCurrentSession();
  const latest = await readEncryptedDmPreview(ctx, userId, conversationId);
  requireCurrentSession();
  if (!latest) return undefined;
  const preview = { text: latest.body, sentAtMs: latest.sentAtMs, authorId: latest.author, count };
  rememberEncryptedPreview(mailbox, conversationId, preview);
  return preview;
}
