import { Principal } from '@icp-sdk/core/principal';
import type { FeatureBackendContext } from './featureRouter';
import { capturePrivateProfileSession } from './privateProfileSession';

type Row = { body: string; kind: string; club: string; idempotency_key: string };
const privatePrefix = 'pii-display-name:';

/** Recipient-side enrichment only: private names never go to the push sender. */
export async function hydrateNotificationNames<T extends Row>(ctx: FeatureBackendContext, rows: readonly T[]): Promise<T[]> {
  const active = capturePrivateProfileSession();
  const subjects = new Map<T, string>();
  const recover = async (row: T) => {
    const title = row.body.split('\u001f')[0];
    if (!['message_chat', 'message_mention', 'message_reply'].includes(row.kind) || !title.startsWith(privatePrefix)) return;
    const reference = title.split(' · ')[0];
    const subject = /^pii-display-name:v1:[a-z0-9-]+:([a-z0-9-]+)$/.exec(reference)?.[1];
    if (subject) {
      try { subjects.set(row, Principal.fromText(subject).toText()); return; } catch { /* Old queue truncated names at 60 characters. */ }
    }
    if (!row.idempotency_key.startsWith('msg-')) return;
    try {
      const [{ readContentInScope }, { getLiveMessageWindow }] = await Promise.all([import('./contentRouting'), import('./features/messaging')]);
      const page = await readContentInScope(ctx, 'messaging', { conversationId: row.club }, owner => getLiveMessageWindow(owner, row.club, row.idempotency_key));
      active();
      const sender = page.messages.find(m => m.id === row.idempotency_key)?.sender.toText();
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
      for (const profile of profiles) if (profile.display_name && !profile.display_name.startsWith(privatePrefix)) names.set(profile.account_id, profile.display_name);
    } catch { /* Name-only enrichment must not hide the inbox. */ }
  }
  active();
  return rows.map(row => {
    const separator = row.body.indexOf('\u001f');
    const title = separator < 0 ? row.body : row.body.slice(0, separator);
    if (!title.startsWith(privatePrefix)) return row;
    const chat = title.includes(' · ') ? title.slice(title.indexOf(' · ')) : '';
    const name = names.get(subjects.get(row) ?? '') ?? 'New message';
    return { ...row, body: name + chat + (separator < 0 ? '' : row.body.slice(separator)) };
  });
}