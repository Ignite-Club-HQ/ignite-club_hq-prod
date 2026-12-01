import type { FeatureBackendContext } from "../featureRouter";
import { capturePrivateProfileSession } from "../privateProfileSession";
import { readEncryptedDmPreview } from "./automaticSetup";
import { encryptedDmMailbox, readEncryptedInboxPreviews, readEncryptedPreview, rememberEncryptedPreview, type EncryptedPreview } from './encryptedPreviewMemory';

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

export const RECENT_ENCRYPTED_DM_PREVIEWS = 8;
const FIRST_PREVIEW_WAIT_MS = 6_000;

export type EncryptedInboxActivity = { id: string; timestamp: number; count: number };

/** On a cold sign-in, let recent previews unlock alongside inbox metadata. */
export async function prepareRecentEncryptedInboxPreviews(
  ctx: FeatureBackendContext, userId: string, rows: readonly EncryptedInboxActivity[],
): Promise<void> {
  const recent = rows.slice(0, RECENT_ENCRYPTED_DM_PREVIEWS);
  const saved = readEncryptedInboxPreviews(encryptedDmMailbox(ctx.target, userId));
  const work = Promise.allSettled(recent.map(row =>
    latestEncryptedInboxPreview(ctx, userId, row.id, row.timestamp, row.count)));
  // Returning users already have readable text while a newer preview unlocks.
  if (recent.every(row => saved.has(row.id))) return;
  // A slow or unavailable authorization/verification read must still leave
  // the thread reachable. A later verified result will update the same row.
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work, new Promise<void>(resolve => {
      timeout = setTimeout(resolve, FIRST_PREVIEW_WAIT_MS);
    })]);
  } finally {
    clearTimeout(timeout);
  }
}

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
  const latest = await readEncryptedDmPreview(ctx, userId, conversationId);
  requireCurrentSession();
  if (!latest) return undefined;
  const preview = { text: latest.body, sentAtMs: latest.sentAtMs, authorId: latest.author, count };
  rememberEncryptedPreview(mailbox, conversationId, preview);
  return preview;
}
