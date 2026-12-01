import { readEncryptedPreview, rememberEncryptedPreview, type EncryptedPreview } from './encryptedPreviewMemory';

/** Confirmed history only; an in-flight outgoing message is not a saved preview. */
export function lastConfirmedEncryptedPreview(messages: readonly { body: string; sentAtMs: number; author: string; delivery: 'confirmed' | 'unconfirmed' }[]): EncryptedPreview | undefined {
  const confirmed = messages.filter(message => message.delivery === 'confirmed');
  const last = confirmed[confirmed.length - 1];
  return last ? { text: last.body, sentAtMs: last.sentAtMs, authorId: last.author, count: confirmed.length } : undefined;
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
export async function latestEncryptedInboxPreview(userId: string, conversationId: string, at: number, count: number): Promise<EncryptedPreview | undefined> {
  const saved = readEncryptedPreview(userId, conversationId);
  if (isLatestEncryptedPreview(saved, at, count)) return saved;
  const key = JSON.stringify([userId, conversationId]);
  let work = refreshing.get(key);
  if (!work) {
    work = refreshEncryptedInboxPreview(userId, conversationId);
    refreshing.set(key, work);
    void work.finally(() => { if (refreshing.get(key) === work) refreshing.delete(key); }).catch(() => undefined);
  }
  // Keep the prior confirmed text visible immediately while the next unlock runs.
  if (saved) { void work.catch(() => undefined); return saved; }
  return work;
}

async function refreshEncryptedInboxPreview(userId: string, conversationId: string): Promise<EncryptedPreview | undefined> {
  const { acquireAutomaticDevSetup } = await import('./automaticSetup');
  const connection = await acquireAutomaticDevSetup(userId, conversationId);
  if (!connection) return undefined;
  try {
    const state = await connection.setup.inspect();
    if (!state.empty && !state.session.length) return undefined;
    const progress = await connection.setup.advance();
    if (progress.kind !== 'ready') return undefined;
    const session = progress.session;
    if (session.scope.principal !== userId || session.scope.conversationId !== conversationId) return undefined;
    await session.refresh();
    const snapshot = session.getSnapshot();
    if (snapshot.phase === 'locked' || snapshot.phase === 'error' || snapshot.phase === 'closed') return undefined;
    const preview = lastConfirmedEncryptedPreview(snapshot.messages);
    if (!preview) return undefined;
    rememberEncryptedPreview(userId, conversationId, preview);
    return preview;
  } finally {
    connection.release();
  }
}