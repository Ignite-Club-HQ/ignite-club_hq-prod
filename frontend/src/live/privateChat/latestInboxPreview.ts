import { readEncryptedPreview, rememberEncryptedPreview, type EncryptedPreview } from './encryptedPreviewMemory';

/** Activity is caller-authorized; an older decrypted row is not the latest. */
export function isLatestEncryptedPreview(preview: EncryptedPreview | undefined, at: number, count: number): preview is EncryptedPreview {
  return !!preview && (preview.sentAtMs >= at || (count > 0 && preview.count !== undefined && preview.count >= count));
}

/** Reuse the normal participant-only session, without moving its read frontier. */
export async function latestEncryptedInboxPreview(userId: string, conversationId: string, at: number, count: number): Promise<EncryptedPreview | undefined> {
  const saved = readEncryptedPreview(userId, conversationId);
  if (isLatestEncryptedPreview(saved, at, count)) return saved;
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
    const last = snapshot.messages[snapshot.messages.length - 1];
    if (!last) return undefined;
    const preview = { text: last.body, sentAtMs: last.sentAtMs, authorId: last.author, count: snapshot.messages.length };
    if (!isLatestEncryptedPreview(preview, at, count)) return undefined;
    rememberEncryptedPreview(userId, conversationId, preview);
    return preview;
  } finally {
    connection.release();
  }
}