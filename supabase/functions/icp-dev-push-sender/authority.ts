import { pitchNotificationRoute, opensPitchBoard } from "../_shared/pitchNotificationRoute.ts";
import { normalizeRsvpReminderText, structuredRsvpReminderText } from '../_shared/rsvpReminderText.ts';
import type { IcpNativeDeliveryAuthority, Reservation } from './delivery.ts';

type Result<T> = { Ok: T } | { Err: string };
export interface NativeQueueActor {
  reserve_native_push(): Promise<Result<Array<{ receipt: string; user: string; token: string; platform: string;
    notification_id: string; kind: string; related_id: string[]; scope: string; key: string; body?: string[];
    private_preview?: [] | [{ binding: string; payload: string }] }>>>;
  settle_native_push(receipt: string, outcome: string): Promise<Result<null>>;
}

const TITLES: Record<string, string> = {
  message_chat: 'New message', message_mention: 'You were mentioned', message_reply: 'New reply to you', event_invite: 'New event', event_updated: 'Event updated', event_note: 'Event note', duty_assigned: 'Duty assigned', role_assigned: 'New role', reward_redeemed: 'Reward redeemed', event_reminder: 'Event reminder',
  event_cancelled: 'Event cancelled', duty_reminder: 'Duty reminder', duty_completed: 'Duty completed',
  photo_prompt_reminder: 'Add your photos', event_points_reminder: 'Event reminder', photo_uploaded: 'New photos',
  photo_comment: 'New comment', photo_reaction: 'New reaction', comment_reaction: 'New comment reaction', comment_reply: 'New reply', club_news: 'Club news',
  payment_reminder: 'Payment reminder', competition_broadcast: 'Competition update', schedule_refresh: 'Schedule updated',
  club_invite: 'Club invitation', team_invite: 'Team invitation', membership_removed: 'Membership update',
  role_removed: 'Role update', message_reaction: 'New reaction', rsvp_update: 'RSVP update', join_request: 'Join request', join_request_approved: 'Join request approved',
  points_awarded: 'Points awarded', early_rsvp_points: 'Early RSVP points', duty_points: 'Duty points',
  attendance_points: 'Attendance points', reward_claimed: 'Reward claimed', reward_unlocked: 'Reward unlocked',
  streak_bonus: 'Streak bonus', streak_progress: 'Streak update', leaderboard_update: 'Leaderboard update',
  join_request_declined: 'Join request declined', pitch_board_substitution: 'Sub due',
  pitch_board_formation: 'Formation changed', pitch_board_team_size: 'Team size changed',
  pitch_board_half_time: 'Half-time', pitch_board_full_time: 'Full-time', pitch_board_game_linked: 'Match linked',
  team_approved: 'Team request approved', team_rejected: 'Team request declined',
  guardian_added: 'Guardian access', season_published: 'Season published', season_archived: 'Season ended',
  player_of_match: 'Player of the match', update_reminder: 'App update available',
};

/** Format the public text carried by the native push payload. */
export function pushText(kind: string, body: string | undefined) {
  // ICP stores "Title<U+001F>text" when it knows the sender/chat name.
  const [named, rest] = (body ?? '').includes('\u001f') ? (body ?? '').split('\u001f') : ['', body ?? ''];
  const reminder = structuredRsvpReminderText(kind, named.trim(), rest);
  const clean = (reminder ?? normalizeRsvpReminderText(kind, rest)).replace(/\s+/g, ' ').trim().slice(0, 240);
  // Only the signed-in recipient can unlock a private name. Never display its
  // internal reference on the lock screen or send it as a Firebase title.
  const safeName = named.startsWith('pii-display-name:') ? (named.split(' · ')[1] ?? '') : named;
  const title = safeName.trim().slice(0, 80) || TITLES[kind] || (kind.startsWith('join_request') ? 'Join request' : 'Ignite Club HQ');
  return { title, body: clean || 'You have a new update.' };
}

export function canSendPrivatePreview(kind: string) {
  return kind === 'pitch_board_substitution' || kind === 'message_chat' || kind === 'message_reply' || kind === 'message_mention';
}

/** No notification bodies, directory reads, Supabase writes or legacy recovery.
 * Canonical ICP reservation is the only source of recipient and device data.
 */
export function createNativeQueueAuthority(actor: NativeQueueActor): IcpNativeDeliveryAuthority {
  return {
    async reserveNext(): Promise<Reservation | undefined> {
      const result = await actor.reserve_native_push();
      if ('Err' in result) throw new Error('ICP native reservation refused');
      const row = result.Ok[0];
      if (!row) return undefined;
      if (row.kind === 'schedule_refresh') {
        if ('Err' in await actor.settle_native_push(row.receipt, 'held')) throw new Error('Could not hold internal ICP notification');
        return undefined;
      }
      // Keep the same account-bound navigation convention as existing ICP push.
      let url = '/notifications';
      const related = row.related_id[0];
      const encryptedPrefix = `encrypted-${row.scope}-`;
      if (['message_chat', 'message_reply', 'message_reaction'].includes(row.kind) && related === row.scope && row.key.startsWith(encryptedPrefix) && row.key.length > encryptedPrefix.length) {
        const message = row.key.slice(encryptedPrefix.length);
        url = `/messages/dm/${encodeURIComponent(related)}?${new URLSearchParams({ message })}`;
      } else if (['message_chat', 'message_mention', 'message_reply', 'message_reaction'].includes(row.kind) && (related || row.scope)) {
        url = `/messages?${new URLSearchParams({ conversation: related || row.scope, message: row.key })}`;
      } else if ((row.kind.startsWith('event') || row.kind.startsWith('duty')) && related) url = `/events/${encodeURIComponent(related)}`;
      else if (row.kind.startsWith('rsvp_') && related) url = `/events/${encodeURIComponent(related)}`;
      else if (opensPitchBoard(row.kind)) url = pitchNotificationRoute(row.kind, related) ?? url;
      else if (row.kind === 'club_news' && related) url = `/news/${encodeURIComponent(related)}`;
      else if (row.kind.startsWith('pitch_board') && related) {
        const [board, match] = related.split('\u001f');
        const pitchRoute = opensPitchBoard(row.kind) ? pitchNotificationRoute(row.kind, related) : undefined;
        if (pitchRoute) url = pitchRoute;
        else if (row.kind === 'pitch_board_substitution' && match && board.startsWith('event-group-')) {
          url = `/events/${encodeURIComponent(match)}?openPitchBoard=1`;
        } else if (match || board.startsWith('evt-')) url = `/events/${encodeURIComponent(match || board)}`;
        else if (board.startsWith('event-group-')) url = `/notifications?open=${encodeURIComponent(row.notification_id)}`;
        else url = `/teams/${encodeURIComponent(board)}?pitchBoard=1`;
      }
      else if (row.kind === 'competition_broadcast' && related) url = `/competitions/${encodeURIComponent(related)}`;
      else if ((row.kind === 'season_published' || row.kind === 'season_archived') && row.scope && related) url = `/clubs/${encodeURIComponent(row.scope)}/seasons/${encodeURIComponent(related)}`;
      else if (row.kind === 'team_approved' && related) url = `/teams/${encodeURIComponent(related)}`;
      else if ((row.kind === 'team_rejected' || row.kind === 'guardian_added') && row.scope) url = `/clubs/${encodeURIComponent(row.scope)}`;
      else if ((row.kind === 'fee_reminder' || row.kind === 'payment_reminder') && row.scope) url = `/pay-fees/${encodeURIComponent(row.scope)}`;
      else if (row.kind.startsWith('role_') || row.kind.startsWith('membership')) url = '/roles';
      else if (row.kind.startsWith('join_request') && row.scope) url = `/clubs/${encodeURIComponent(row.scope)}`;
      else if (row.kind === 'club_invite' && related) url = `/clubs/${encodeURIComponent(related)}`;
      else if (row.kind === 'team_invite' && related) url = `/teams/${encodeURIComponent(related)}`;
      else if (row.kind === 'photo_prompt_reminder' && related) url = `/media?event=${encodeURIComponent(related)}&upload=1`;
      else if (['photo_uploaded', 'photo_reaction', 'photo_comment', 'comment_reply', 'comment_reaction'].includes(row.kind) && related) {
        url = `/media?photo=${encodeURIComponent(related)}${['photo_comment', 'comment_reply', 'comment_reaction'].includes(row.kind) ? '&comments=1' : ''}`;
      } else if (row.kind === 'leaderboard_update' || row.kind.startsWith('streak_')) url = '/leaderboard';
      else if (row.kind.startsWith('reward_') || ['points_awarded', 'early_rsvp_points', 'duty_points', 'attendance_points', 'player_of_match'].includes(row.kind)) url = '/profile?section=points-history';
      else if (row.kind === 'update_reminder') url = `/notifications?open=${encodeURIComponent(row.notification_id)}`;
      const attachment = row.private_preview?.[0];
      const pitchBindingMatches = row.kind !== 'pitch_board_substitution' ||
        (attachment?.binding === row.key && row.notification_id === `${row.key}-${row.user}`);
      const preview = canSendPrivatePreview(row.kind) && pitchBindingMatches ? attachment : undefined;
      return { receipt: row.receipt,
        device: { user: row.user, token: row.token, platform: row.platform, active: true },
        payload: { notification: pushText(row.kind, row.body?.[0]), data: {
          ignite_backend: 'icp-dev', recipient: row.user, notification_id: row.notification_id, kind: row.kind, url,
          ...(preview && { preview_cipher: preview.payload, preview_binding: preview.binding, preview_scope: row.scope }),
        } },
      };
    },
    async settle(receipt, outcome) {
      // Initial rollout deliberately holds definite failures too. Retry policy
      // must be added on ICP, never silently invented by the hosting adapter.
      const status = outcome.status === 'retry' ? 'held' : outcome.status;
      return 'Ok' in await actor.settle_native_push(receipt, status);
    },
  };
}
