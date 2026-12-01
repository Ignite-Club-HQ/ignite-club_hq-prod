import type { FeatureBackendContext } from "../featureRouter";
import { capturePrivateProfileSession } from "../privateProfileSession";
import { readEncryptedPreview, rememberEncryptedPreview, type EncryptedPreview } from './encryptedPreviewMemory';

/** Confirmed history only; an in-flight outgoing message is not a saved preview. */
export function lastConfirmedEncryptedPreview(messages: readonly { body: string; sentAtMs: number; author: string; delivery: 'confirmed' | 'unconfirmed' }[]): EncryptedPreview | undefined {
  const confirmed = messages.filter(message => message.delivery === 'confirmed');
  const last = confirmed[confirmed.length - 1];
  return last ? { text: last.body, sentAtMs: last.sentAtMs, authorId: last.author, count: undefined } : undefined;
}

export function encryptedInboxPreviewState(preview: EncryptedPreview | undefined, at: number, count: number) {
  return { text: preview?.text ?? '', image_url: null, created_at: new Date(preview?.sentAtMs ?? at).toISOString(),
    author_id: preview?.authorId ?? null, encrypted_message_count: count,
    encrypted_preview_loading: !isLatestEncryptedPreview(preview, at, count) };
}

const refreshing = new Map<string, Promise<EncryptedPreview | undefined>>();

/** Activity is caller-authorized; an older decrypted row is not the latest. */
export function isLatestEncryptedPreview(preview: EncryptedPreview | undefined, at: number, count: number): preview is EncryptedPreview {
  return !!preview && (preview.sentAtMs >= at || (count > 0 && preview.count !== undefined && preview.count >= count));
}

/** Reuse the normal participant-only session, without moving its read frontier. */
export async function latestEncryptedInboxPreview(ctx: FeatureBackendContext, userId: string, conversationId: string, at: number, count: number): Promise<EncryptedPreview | undefined> {
  const saved = readEncryptedPreview(userId, conversationId);
  if (isLatestEncryptedPreview(saved, at, count)) return saved;
  const key = JSON.stringify([ctx.target.host, ctx.target.canisterIds.messaging_domain, userId, conversationId]);
  let work = refreshing.get(key);
  if (!work) {
    work = refreshEncryptedInboxPreview(ctx, userId, conversationId, count);
    refreshing.set(key, work);
    void work.finally(() => { if (refreshing.get(key) === work) refreshing.delete(key); }).catch(() => undefined);
  }
  return work;
}

async function refreshEncryptedInboxPreview(ctx: FeatureBackendContext, userId: string, conversationId: string, count: number): Promise<EncryptedPreview | undefined> {
  const requireCurrentSession = capturePrivateProfileSession();
  const { readEncryptedDmPreview } = await import("./automaticSetup");
  requireCurrentSession();
  const latest = await readEncryptedDmPreview(ctx, userId, conversationId);
  requireCurrentSession();
  if (!latest) return undefined;
  const preview = { text: latest.body, sentAtMs: latest.sentAtMs, authorId: latest.author, count };
  rememberEncryptedPreview(userId, conversationId, preview);
  return preview;
}
