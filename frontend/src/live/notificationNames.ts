import type { FeatureBackendContext } from './featureRouter';
import { capturePrivateProfileSession } from './privateProfileSession';
import { messageReactionActor, notificationDisplayName, notificationPrincipal, readNotificationActivityNames, type OwnedNotificationRow } from './notificationActivityNames';

const chatMessageKinds = new Set(['message_chat', 'message_mention', 'message_reply']);
const privatePrefix = 'pii-display-name:';

/** Recipient-side enrichment only: private names never go to the push sender. */
export async function hydrateNotificationNames<T extends OwnedNotificationRow>(ctx: FeatureBackendContext, rows: readonly T[]): Promise<T[]> {
  const active = capturePrivateProfileSession();
  const viewer = ctx.identity.getPrincipal().toText();
  const activities = readNotificationActivityNames(ctx, rows, viewer, active).catch(() => new Map<T, string>());
  const subjects = new Map<T, string>();
  const recover = async (row: T) => {
    if (row.user !== viewer) return;
    if (row.kind === 'message_reaction') {
      const actor = messageReactionActor(row, viewer);
      const title = row.body.split('\u001f')[0];
      if (actor && (!row.body.includes('\u001f') || title.startsWith(privatePrefix))) subjects.set(row, actor);
      return;
    }
    const title = row.body.split('\u001f')[0];
    if (!chatMessageKinds.has(row.kind) || !title.startsWith(privatePrefix)) return;
    const reference = title.split(' · ')[0];
    const subject = /^pii-display-name:v1:[a-z0-9-]+:([a-z0-9-]+)$/.exec(reference)?.[1];
    const principal = subject && notificationPrincipal(subject);
    if (principal) {
      subjects.set(row, principal);
      return;
    }
    if (!row.idempotency_key.startsWith('msg-')) return;
    try {
      const [{ readContentInScope }, { readLiveMessageAlertSender }] = await Promise.all([import('./contentRouting'), import('./features/messaging')]);
      const sender = await readContentInScope(ctx, 'messaging', { conversationId: row.club }, owner => readLiveMessageAlertSender(owner, row.club, row.idempotency_key));
      active();
      // A truncated reference must still belong to this exact message's sender.
      if (sender && subject && sender.startsWith(subject)) subjects.set(row, sender);
    } catch { /* Deleted/unreadable messages retain a neutral title. */ }
  };
  for (let i = 0; i < rows.length; i += 4) await Promise.all(rows.slice(i, i + 4).map(recover));
  const names = new Map<string, string>();
  if (subjects.size) {
    try {
      const { listLiveProfilesByIds } = await import('./features/identityAccessClient');
      const profiles = await listLiveProfilesByIds(ctx, [...new Set(subjects.values())]);
      active();
      for (const profile of profiles) {
        const name = notificationDisplayName(profile.display_name);
        if (name) names.set(profile.account_id, name);
      }
    } catch { /* Name-only enrichment must not hide the inbox. */ }
  }
  const activityNames = await activities;
  active();
  return rows.map(row => {
    const activity = activityNames.get(row);
    if (activity) return { ...row, body: activity };
    const name = names.get(subjects.get(row) ?? '');
    const separator = row.body.indexOf('\u001f');
    const title = separator < 0 ? row.body : row.body.slice(0, separator);
    if (row.kind === 'message_reaction' && separator < 0 && name) return { ...row, body: name + '\u001f' + row.body };
    if (!title.startsWith(privatePrefix)) return row;
    const chat = title.includes(' · ') ? title.slice(title.indexOf(' · ')) : '';
    return { ...row, body: (name ?? 'New message') + chat + (separator < 0 ? '' : row.body.slice(separator)) };
  });
}
