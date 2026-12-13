import { normalizeRsvpReminderText } from '../../../../supabase/functions/_shared/rsvpReminderText';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const commentReactionKey = new RegExp(`^photo-comment-reaction:${uuid}:(${uuid})$`);
const commentReactionText = 'Someone reacted to your gallery comment.';

/** The gallery trigger records the exact reactor. Reuse the in-app name token
 * and the viewer's existing profile read policy for already delivered rows. */
export function supabaseNotificationMessage(row: { type: string; message: string; dedupe_key: string | null }): string {
  if (row.type !== 'comment_reaction' || row.message !== commentReactionText || !row.dedupe_key) {
    return normalizeRsvpReminderText(row.type, row.message);
  }
  const actor = commentReactionKey.exec(row.dedupe_key)?.[1];
  return actor ? `{u:${actor}} reacted to your gallery comment.` : row.message;
}
