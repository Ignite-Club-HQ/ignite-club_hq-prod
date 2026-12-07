import { newestNotificationsFirst } from "./notificationOrder";

const RSVP_BURST_MS = 2 * 60_000;
const EMAIL_AWARD = /^(?:🎯\s*)?Early bird bonus!/i;
const ICP_AWARD = /^\+\d+ reward points for responding early!$/i;

type InboxRow = {
  id: string;
  type: string;
  message: string;
  created_at: string;
  user_id?: string;
  club_id?: string | null;
  club?: string | null;
  related_id?: string | null;
  read?: boolean;
  is_read?: boolean;
};

export type GroupedNotification<T> = T & { groupIds?: string[] };

/** Summarize back-to-back awards without changing the inbox or points ledger. */
export function groupEarlyRsvpNotifications<T extends InboxRow>(rows: readonly T[]): GroupedNotification<T>[] {
  const groups: T[][] = [];
  const seenAwardIds = new Set<string>();
  const latestByClub = new Map<string, { timestamp: number; rows: T[] }>();

  for (const row of newestNotificationsFirst(rows)) {
    const emailAward = EMAIL_AWARD.test(row.message);
    const club = row.club_id || row.club || (emailAward ? row.related_id : null);
    const timestamp = Date.parse(row.created_at);
    // The scheduled reminder shares the same type, but isn't an award.
    if (row.type !== "early_rsvp_points" || !(emailAward || ICP_AWARD.test(row.message)) ||
        !club || !Number.isFinite(timestamp)) {
      groups.push([row]);
      continue;
    }
    if (seenAwardIds.has(row.id)) continue;
    seenAwardIds.add(row.id);

    const key = JSON.stringify([row.user_id, club]);
    const previous = latestByClub.get(key);
    if (previous && previous.timestamp - timestamp <= RSVP_BURST_MS) {
      previous.rows.push(row);
    } else {
      const group = [row];
      groups.push(group);
      latestByClub.set(key, { timestamp, rows: group });
    }
  }

  return groups.map(group => {
    const [latest] = group;
    if (group.length === 1) return latest;
    const representative = group.find(row => (row.read ?? row.is_read) === false) ?? latest;
    return {
      ...representative,
      id: latest.id,
      created_at: latest.created_at,
      message: `Early bird bonuses for ${group.length} RSVPs. View points history.`,
      groupIds: group.map(row => row.id),
    };
  });
}
