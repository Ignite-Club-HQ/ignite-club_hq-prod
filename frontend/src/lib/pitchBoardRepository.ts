import { queryOptions } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { withFeatureBackend, type FeatureBackendContext } from '@/live/featureRouter';
import { writeOnce } from '@/live/clubScope';
import type { PitchPosition } from '@/components/pitch/PositionBadge';
import { isPersonalPitchKey, type PitchSubPlayers } from './pitchSubPreview';

const positions: readonly string[] = ['GK', 'DEF', 'MID', 'FWD'];
const canonicalPositions = (values: string[]) => values.filter(
  (value): value is PitchPosition => positions.includes(value),
);

export function pitchPlayerPositionsQuery(teamId: string, userId: string | undefined, icp: boolean) {
  return queryOptions({
    queryKey: ['team-player-positions', teamId, userId, icp],
    queryFn: async () => {
      if (icp) return withFeatureBackend('membership', {
        supabase: async () => { throw new Error('ICP player positions required'); },
        icp: async ctx => {
          const { getLiveTeamPlayerPositionsV2 } = await import('@/live/features/club');
          const rows = await getLiveTeamPlayerPositionsV2(ctx, teamId);
          return rows.map(row => ({
            user_id: row.member_id.replace(/^principal:/, ''),
            child_id: null,
            preferred_positions: canonicalPositions(row.positions),
            jersey_number: Array.isArray(row.jersey_number)
              ? row.jersey_number[0] ?? null : row.jersey_number ?? null,
          }));
        },
      }, { teamId });
      const { data, error } = await supabase.from('team_player_positions').select('*').eq('team_id', teamId);
      if (error) throw error;
      return (data ?? []).map(row => ({
        user_id: row.user_id, child_id: row.child_id,
        preferred_positions: canonicalPositions(row.preferred_positions ?? []),
        jersey_number: row.jersey_number,
      }));
    },
    staleTime: 30_000,
    gcTime: 10 * 60_000,
  });
}

export async function readPitchNotificationPreference(userId: string, icp: boolean): Promise<boolean> {
  if (icp) return withFeatureBackend('notifications', {
    supabase: async () => { throw new Error('ICP preferences required'); },
    icp: async ctx => {
      const { getLiveNotificationPreferences } = await import('@/live/features/notifications');
      return (await getLiveNotificationPreferences(ctx, userId)).pitchBoardEnabled;
    },
  }, { shared: 'person' });
  const { data, error } = await supabase.from('notification_preferences')
    .select('pitch_board_enabled').eq('user_id', userId).single();
  if (error) throw error;
  return data?.pitch_board_enabled ?? true;
}

/** Sub-due alert from the open board to the runner and match staff (no child names). */
export async function notifyIcpSubstitutionDue(
  teamId: string, eventId: string | null, userId: string, key: string, preview?: string, players?: PitchSubPlayers[],
) {
  return withFeatureBackend('membership', {
    supabase: async () => { throw new Error('ICP substitution reminder required'); },
    icp: async ctx => {
      const caller = ctx.identity?.getPrincipal().toText();
      if (!caller || caller !== userId.replace(/^principal:/, '')) throw new Error('Pitch-board account changed');
      if (preview !== undefined || players?.length) {
        const count = await withNamedSubAlerts(ctx, teamId, eventId, [{ key, dueMs: Date.now(), preview, players }], true);
        if (count !== undefined) return count;
      }
      if (isPersonalPitchKey(key)) throw new Error('Personal Pitch Board alerts require the updated queue');
      if (teamId.startsWith('event-group-')) {
        const { notifyLiveGroupPitch } = await import('@/live/features/events');
        return notifyLiveGroupPitch(ctx, teamId.slice('event-group-'.length), 'substitution', '', key);
      }
      // Same audience as email mode: the runner, the team's coaches/admins and
      // the linked match's Subs Manager, honouring the team's alert switches.
      const { livePitchRecipients } = await import('@/components/pitch/hooks/livePitchNotifications');
      const recipients = await livePitchRecipients(ctx, teamId, eventId, caller, true, true);
      const userIds = [...new Set(recipients.userIds.map(id => id.replace(/^principal:/, '')))];
      const { fanOutLiveNotifications } = await import('@/live/features/notifications');
      return fanOutLiveNotifications(ctx, {
        userIds, clubId: recipients.clubId, kind: 'pitch_board_substitution',
        // Child names are PII; the alert carries only the summary.
        body: 'A planned substitution is due', relatedId: eventId ? teamId + "\u001f" + eventId : teamId,
        idempotencyKeyPrefix: key,
      });
    },
  }, writeOnce(teamId.startsWith('event-group-') ? { eventGroupId: teamId.slice('event-group-'.length) } : { teamId }));
}
/**
 * Registers the board's upcoming sub due times on the secure alert service so
 * staff still get the alert with the phone locked or the app closed. Each call
 * replaces the board's list; an empty list cancels. No child names are sent.
 */
export async function scheduleIcpSubAlerts(
  teamId: string, eventId: string | null, userId: string,
  alerts: SubAlert[],
) {
  return withFeatureBackend('membership', {
    supabase: async () => { throw new Error('ICP substitution reminder required'); },
    icp: async ctx => {
      const caller = ctx.identity?.getPrincipal().toText();
      if (!caller || caller !== userId.replace(/^principal:/, '')) throw new Error('Pitch-board account changed');
      if (alerts.length === 0 || alerts.some(alert => alert.preview !== undefined || alert.players?.length)) {
        const count = await withNamedSubAlerts(ctx, teamId, eventId, alerts, false);
        if (count !== undefined) return count;
      }
      if (alerts.some(alert => isPersonalPitchKey(alert.key))) throw new Error('Personal Pitch Board alerts require the updated queue');
      const { connectLiveNotificationQueue } = await import('@/live/domains');
      const { actor } = await connectLiveNotificationQueue(ctx.target, ctx.identity);
      let clubId = '';
      let userIds: string[] = [];
      if (alerts.length > 0) {
        const { livePitchRecipients } = await import('@/components/pitch/hooks/livePitchNotifications');
        const recipients = await livePitchRecipients(ctx, teamId, eventId, caller, true, true);
        clubId = recipients.clubId;
        userIds = [...new Set(recipients.userIds.map(id => id.replace(/^principal:/, '')))];
      } else {
        clubId = 'none';
      }
      const result = await actor.schedule_pitch_sub_alerts(
        teamId, clubId, userIds, teamId,
        // The shared-match relay adds this namespace to the open-board key.
        // Use the identical ID for its server timer, not a second notification.
        [...new Map(alerts.map(a => [a.key, a])).values()].map(a => ({
          key: teamId.startsWith('event-group-') ? `pitch-${teamId.slice('event-group-'.length)}-${a.key}` : a.key,
          due_ms: BigInt(Math.max(0, Math.round(a.dueMs))),
        })),
        eventId ? [eventId] : [],
      );
      if ('Err' in result) throw new Error(result.Err);
      return Number(result.Ok);
    },
  }, writeOnce(teamId.startsWith('event-group-') ? { eventGroupId: teamId.slice('event-group-'.length) } : { teamId }));
}

type SubAlert = { key: string; dueMs: number; preview?: string; players?: PitchSubPlayers[] };
function placedSubKey(board: string, key: string) {
  return board.startsWith('event-group-') ? `pitch-${board.slice('event-group-'.length)}-${key}` : key;
}

async function withNamedSubAlerts(
  ctx: FeatureBackendContext, board: string, event: string | null, alerts: SubAlert[], immediate: boolean,
): Promise<number | undefined> {
  const { connectLiveEventsDomain } = await import('@/live/domains');
  const { actor } = await connectLiveEventsDomain(ctx.target, ctx.identity);
  if (typeof actor.pitch_sub_push !== 'function') return;
  const { capturePrivateProfileSession } = await import('@/live/privateProfileSession');
  const active = capturePrivateProfileSession();
  let club = 'none';
  let matchId = event;
  if (board.startsWith('event-group-')) {
    const id = board.slice('event-group-'.length);
    const [{ getLiveEventGroup }, { unwrapCandid }] = await Promise.all([
      import('@/live/features/events'), import('@/live/features/candid'),
    ]);
    const [group, owner] = await Promise.all([
      getLiveEventGroup(ctx, id),
      unwrapCandid(actor.read_account_read_event_group_club(id), 'Read Pitch Board club'),
    ]);
    if (!group || !owner[0] || (event && group.event_id !== event)) {
      throw new Error('Match is outside this Pitch Board');
    }
    club = owner[0];
    matchId = group.event_id;
  } else if (alerts.length > 0) {
    const { getLiveTeam } = await import('@/live/features/club');
    const [team] = await getLiveTeam(ctx, board);
    if (!team?.club_id) throw new Error('Pitch Board has no club scope');
    club = team.club_id;
  }
  const scope = { board, club, event: matchId ? [matchId] as [string] : [] as [] };
  try {
    active();
    const unique = [...new Map(alerts.map(alert => [alert.key, alert])).values()];
    const schedule = unique.map(alert => {
      const players: [] | [PitchSubPlayers[]] = alert.players?.length ? [alert.players] : [];
      return { key: placedSubKey(board, alert.key), due_ms: BigInt(Math.max(0, Math.round(alert.dueMs))), players, sealed: [] };
    });
    const needsTargets = unique.some((alert, index) => !!alert.preview && schedule[index].key.length <= 128);
    const readTargets = () => {
      active();
      return actor.pitch_sub_push(scope, { Targets: null });
    };
    const prepare = async () => {
      if (!needsTargets) return schedule;
      const { prepareNativeChatPreviews } = await import('@/live/nativeChatPreview');
      const targets = readTargets().catch(readTargets).then(result => {
        if ('Err' in result || !('Targets' in result.Ok)) return [];
        return result.Ok.Targets;
      }).catch(() => []);
      const account = ctx.identity.getPrincipal().toText();
      return Promise.all(schedule.map(async (row, index) => {
        const preview = unique[index].preview;
        const sealed = preview ? await prepareNativeChatPreviews(
          () => isPersonalPitchKey(row.key) ? targets.then(devices => devices.filter(device => device.recipient === account)) : targets,
          club, row.key, preview, undefined, Number(row.due_ms) + 5 * 60_000, 15_000,
        ) : [];
        return { ...row, sealed };
      }));
    };

    if (!immediate) {
      // Register delivery without waiting for encryption. Start the device
      // read while the schedule is in flight so it has more time before lock.
      const scheduled = actor.pitch_sub_push(scope, { Schedule: schedule });
      const prepared = needsTargets ? prepare().catch(() => []) : undefined;
      const result = await scheduled;
      if ('Err' in result) throw new Error(result.Err);
      if (!('Scheduled' in result.Ok)) throw new Error('Unexpected Pitch Board alert result');
      if (prepared && result.Ok.Scheduled > 0n) {
        void prepared.then(async rows => {
          active();
          const previews = rows.filter(row => row.sealed.length > 0);
          if (previews.length) {
            const attached = await actor.pitch_sub_push(scope, { Previews: previews });
            if ('Err' in attached) throw new Error(attached.Err);
          }
        }).catch(() => console.warn('Pitch Board push previews were not confirmed'));
      }
      return Number(result.Ok.Scheduled);
    }
    const [row] = await prepare();
    active();
    const result = await actor.pitch_sub_push(scope, { Queue: row });
    if ('Err' in result) throw new Error(result.Err);
    if ('Queued' in result.Ok) return Number(result.Ok.Queued);
    throw new Error('Unexpected Pitch Board alert result');
  } catch (error) {
    const message = String(error);
    if (/has no update method|method not found/i.test(message) && /\bpitch_sub_push\b/.test(message)) return;
    throw error;
  }
}

/** One alert per due window, even when multiple players change together. */
export function pitchSubAlertKey(runId: string, sub: { half: number; time: number; playerOut: { id: string }; playerIn: { id: string } }, personal = false) {
  const suffix = personal ? '-self' : '';
  return `pitch-sub-${runId}-${sub.half}-${Math.round(sub.time)}`.slice(0, 128 - suffix.length) + suffix;
}

/** The authenticated email-mode handler infers the recipient. */
export async function notifyMyMockSubstitution(userId: string, key: string, preview: string) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session || session.user.id !== userId) throw new Error('Pitch-board account changed');
  const { data, error } = await supabase.functions.invoke('test-push-notification', {
    headers: { Authorization: `Bearer ${session.access_token}` },
    body: { mockSubstitution: { key, preview } },
  });
  if (error || (!data?.duplicate && (!data?.notificationId || typeof data.pushSent !== 'boolean'))) {
    throw new Error('Personal substitution delivery could not be confirmed');
  }
}

/** ICP's registered server timer owns closed-board substitution delivery. */
export function shouldTriggerImmediatePitchCheck(source: string, icp: boolean): boolean {
  return !(icp && source === 'client-pending-sub-sync');
}
