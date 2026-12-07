import { Principal } from '@icp-sdk/core/principal';
import type { FeatureBackendContext } from './featureRouter';

export type OwnedNotificationRow = {
  id: string;
  user: string;
  body: string;
  kind: string;
  club: string;
  related_id: readonly string[];
  idempotency_key: string;
};

export function notificationPrincipal(value: string): string | undefined {
  if (!/^[a-z2-7-]{1,63}$/.test(value)) return;
  try {
    const principal = Principal.fromText(value);
    if (!principal.isAnonymous() && principal.toText() === value) return value;
  } catch { /* The exact recorded value must be a canonical principal. */ }
}

export function notificationDisplayName(value: string | null | undefined): string | undefined {
  const name = value?.trim();
  if (name && !/^(?:a member|member|someone|unknown|new message)$/i.test(name)
    && !name.includes('pii-display-name:') && !name.includes('\u001f') && !name.includes('{u:')) return name;
}

// ICP principals and resource IDs both contain hyphens. Validate the full
// principal and accept a split only when the notification format is unambiguous.
function principalAndResource(value: string, resourceMatches: (value: string) => boolean) {
  let match: { principal: string; resource: string } | undefined;
  for (let i = value.indexOf('-'); i !== -1 && i <= 63; i = value.indexOf('-', i + 1)) {
    const resource = value.slice(i + 1);
    const principal = resourceMatches(resource) ? notificationPrincipal(value.slice(0, i)) : undefined;
    if (principal) {
      if (match) return;
      match = { principal, resource };
    }
  }
  return match;
}

export function messageReactionActor(row: OwnedNotificationRow, viewer: string): string | undefined {
  const prefix = `chat-message-reaction-${row.club}-`;
  const suffix = `-${viewer}`;
  if (row.user !== viewer || row.related_id[0] !== row.club || row.related_id.length !== 1
    || !row.id.startsWith(prefix) || !row.id.endsWith(suffix)) return;
  // The queue stores the delivery key in the row ID and the original message
  // jump link in idempotency_key. Those two message identifiers can differ.
  const payload = row.id.slice(prefix.length, -suffix.length);
  let actor: string | undefined;
  for (let i = payload.lastIndexOf('-'); i > 0 && payload.length - i <= 64; i = payload.lastIndexOf('-', i - 1)) {
    const candidate = notificationPrincipal(payload.slice(i + 1));
    if (!candidate) continue;
    if (actor) return;
    actor = candidate;
  }
  return actor;
}

const activityBodies = {
  rsvp_update: 'A member updated their RSVP',
  duty_completed: 'An event duty has been completed',
  event_note: 'A note has been added to the event',
  photo_uploaded: 'New photos were shared in your gallery.',
  photo_comment: 'Someone commented on your photo.',
  photo_reaction: 'Someone reacted to your photo.',
  comment_reply: 'Someone replied to your gallery comment.',
  comment_reaction: 'Someone reacted to your gallery comment.',
} as const;
type ActivityKind = keyof typeof activityBodies;
type Activity = {
  kind: ActivityKind;
  club: string;
  related: string;
  title: string;
  actor?: string;
  child?: string;
  comment?: string;
  noteStamp?: string;
};

function recordedActivity(row: OwnedNotificationRow, viewer: string): Activity | undefined {
  const [related] = row.related_id;
  const key = row.idempotency_key;
  if (!related || row.related_id.length !== 1 || !row.club || row.user !== viewer || row.id !== `${key}-${viewer}`) return;
  const kind = row.kind as ActivityKind;
  const split = row.body.indexOf('\u001f');
  const title = split < 0 ? '' : row.body.slice(0, split + 1);
  if (row.body.slice(title.length) !== activityBodies[kind]) return;
  const activity = { kind, club: row.club, related, title };

  if (kind === 'rsvp_update') {
    const prefix = `rsvp-update-${related}-`;
    const payload = key.startsWith(prefix) ? /^(.*)-[1-9]\d*-(?:going|maybe|not_going)$/.exec(key.slice(prefix.length)) : null;
    if (!payload) return;
    const childPrefix = `child-${row.club}-`;
    const subject = principalAndResource(payload[1], value => value === 'self' || value.startsWith(childPrefix));
    if (subject) return { ...activity, actor: subject.principal, child: subject.resource === 'self' ? undefined : subject.resource };
    return;
  }
  if (kind === 'duty_completed') {
    const prefix = `duty-completed-${related}-`;
    const payload = key.startsWith(prefix) ? /^(.*)-\d+$/.exec(key.slice(prefix.length)) : null;
    const actor = payload && notificationPrincipal(payload[1]);
    if (actor) return { ...activity, actor };
    return;
  }
  if (kind === 'event_note') {
    const prefix = `event-note-${related}-`;
    const stamp = key.startsWith(prefix) && key.slice(prefix.length);
    if (stamp && /^[1-9]\d*$/.test(stamp)) return { ...activity, noteStamp: stamp };
    return;
  }

  const prefix = `gallery-${row.club}:`;
  if (!key.startsWith(prefix)) return;
  const gallery = key.slice(prefix.length);
  const separator = gallery.indexOf(':');
  if (separator < 0) return;
  const owner = gallery.slice(0, separator);
  const action = gallery.slice(separator + 1);
  if (!notificationPrincipal(owner) || !action) return;
  const commentPrefix = `comment-${related}-`;
  if (kind === 'photo_uploaded' && action.startsWith('upload-')) return { ...activity, actor: owner };
  if (kind === 'photo_reaction' && action.startsWith(`reaction-${related}-`)) {
    const payload = /^(.*)-[1-9]\d*$/.exec(action.slice(`reaction-${related}-`.length));
    const actor = payload && notificationPrincipal(payload[1]);
    if (actor) return { ...activity, actor };
  }
  if (kind === 'comment_reaction' && action.startsWith(`comment-reaction-${commentPrefix}`)) {
    const payload = /^\d+-(.*)$/.exec(action.slice(`comment-reaction-${commentPrefix}`.length));
    const actor = payload && notificationPrincipal(payload[1]);
    if (actor) return { ...activity, actor };
  }
  if ((kind === 'photo_comment' || kind === 'comment_reply') && action.startsWith(commentPrefix)
    && /^\d+$/.test(action.slice(commentPrefix.length))) return { ...activity, comment: action };
}

function namedActivity(activity: Activity, name?: string, child?: string): string | undefined {
  if (activity.kind === 'rsvp_update') {
    if (name && child) return `${name} updated the RSVP for ${child}`;
    if (child) return `${child}’s RSVP was updated`;
    if (name) return activity.child ? `${name} updated a child’s RSVP` : `${name} updated their RSVP`;
  }
  if (!name) return;
  switch (activity.kind) {
    case 'duty_completed': return `${name}’s event duty was completed`;
    case 'event_note': return `${name} added an event note`;
    case 'photo_uploaded': return `${name} shared new photos in your gallery.`;
    case 'photo_comment': return `${name} commented on your photo.`;
    case 'photo_reaction': return `${name} reacted to your photo.`;
    case 'comment_reply': return `${name} replied to your gallery comment.`;
    case 'comment_reaction': return `${name} reacted to your gallery comment.`;
  }
}

/** Reuse the owning event/gallery reads and club relationship name access.
 * The stored body and lock-screen payload stay independent of browser-only names. */
export async function readNotificationActivityNames<T extends OwnedNotificationRow>(
  ctx: FeatureBackendContext, rows: readonly T[], viewer: string, active: () => void,
): Promise<Map<T, string>> {
  const byClub = new Map<string, { row: T; activity: Activity }[]>();
  for (const row of rows) {
    const activity = recordedActivity(row, viewer);
    if (!activity) continue;
    const group = byClub.get(activity.club) ?? [];
    group.push({ row, activity });
    byClub.set(activity.club, group);
  }
  const out = new Map<T, string>();
  if (!byClub.size) return out;
  const { readContentInScope } = await import('./contentRouting');
  const { listLiveProfilesByIds } = await import('./features/identityAccessClient');
  const groups = [...byClub];
  for (let first = 0; first < groups.length; first += 4) {
    await Promise.all(groups.slice(first, first + 4).map(async ([clubId, group]) => {
      const photoComments = new Map<string, ReturnType<typeof readComments>>();
      const coachNotes = new Map<string, ReturnType<typeof readNote>>();
      const readComments = async (photoId: string) => {
        const { listLiveComments } = await import('./features/media');
        return readContentInScope(ctx, 'media', { photoId }, owner => listLiveComments(owner, photoId)).catch(() => []);
      };
      const readNote = async (eventId: string) => {
        const { getLiveCoachNote } = await import('./features/events');
        return readContentInScope(ctx, 'events', { eventId }, owner => getLiveCoachNote(owner, eventId)).catch(() => []);
      };
      for (let offset = 0; offset < group.length; offset += 4) {
        await Promise.all(group.slice(offset, offset + 4).map(async ({ activity }) => {
          if (activity.comment) {
            let pending = photoComments.get(activity.related);
            if (!pending) {
              pending = readComments(activity.related);
              photoComments.set(activity.related, pending);
            }
            const comments = await pending;
            const comment = comments.find(comment => comment.id === activity.comment && comment.asset_id === activity.related && !comment.deleted
              && (comment.reply_to_id.length === 1) === (activity.kind === 'comment_reply'));
            if (comment) activity.actor = comment.author.toText();
          } else if (activity.noteStamp) {
            let pending = coachNotes.get(activity.related);
            if (!pending) {
              pending = readNote(activity.related);
              coachNotes.set(activity.related, pending);
            }
            const [note] = await pending;
            if (note?.event_id === activity.related && note.updated_at_ms.toString() === activity.noteStamp) activity.actor = note.updated_by.toText();
          }
        }));
        active();
      }
      const adults = [...new Set(group.flatMap(({ activity }) => activity.actor ? [activity.actor] : []))];
      const children = [...new Set(group.flatMap(({ activity }) => activity.child ? [activity.child] : []))];
      const [profiles, childNames] = await Promise.all([
        adults.length ? listLiveProfilesByIds(ctx, adults, { clubId }).catch(() => []) : [],
        children.length ? readContentInScope(ctx, 'events', { clubId }, async owner => {
          const { resolveLivePiiTextBatch } = await import('./features/vault');
          return resolveLivePiiTextBatch(owner, children, 'name', 'event_roster', 'Event roster child names');
        }).catch(() => new Map<string, string>()) : new Map<string, string>(),
      ]);
      active();
      const names = new Map<string, string | undefined>(
        profiles.map(profile => [profile.account_id, notificationDisplayName(profile.display_name)] as const),
      );
      for (const { row, activity } of group) {
        const text = namedActivity(activity, names.get(activity.actor ?? ''), notificationDisplayName(childNames.get(activity.child ?? '')));
        if (text) out.set(row, activity.title + text);
      }
    }));
  }
  return out;
}
