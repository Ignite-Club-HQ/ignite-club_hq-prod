/**
 * ICP notification tap -> in-app route.
 *
 * The notification_queue canister has no per-type route metadata (chat/event
 * containers live in Supabase-shaped tables that don't exist on-chain), so
 * ICP notification rows carry just `kind`, `related_id`, `club`, and
 * `idempotency_key` (doubling as the message id for chat notifications — see
 * backend/notification_queue/src/main.mo ~955-972). This resolves a route the
 * same way the Supabase switches in AppHeader.tsx / NotificationsPage.tsx do.
 */
import { opensPitchBoard, pitchNotificationRoute } from "../../../supabase/functions/_shared/pitchNotificationRoute";
import type { FeatureBackendContext } from "@/live/featureRouter";
import { encryptedNotificationMessageId } from '@/live/privateChat/notificationJump';

export interface IcpNotificationRouteInput {
  kind: string;
  relatedId: string | null;
  club: string | null;
  messageId: string | null;
}

const FALLBACK = "/notifications";

/**
 * message_chat conversation ids double as the on-chain conversation's id
 * (club/team chat use the club/team id directly; club-admin threads use
 * `club-admin-<clubId>-<member>`; groups/DMs use a canister-generated id).
 * The conversation's canonical `kind` string (see messaging_domain's
 * `inferConversationKind` / `ensure_*` helpers) is the only reliable way to
 * tell them apart, so look it up instead of guessing from the id shape.
 */
async function resolveChatRoute(
  ctx: FeatureBackendContext,
  conversationId: string,
  messageId: string | null,
): Promise<string> {
  const targetMessageId = encryptedNotificationMessageId(conversationId, messageId);
  const suffix = targetMessageId ? `?message=${encodeURIComponent(targetMessageId)}` : "";
  try {
    const { getLiveGroupMetadata } = await import("@/live/features/messaging");
    const { withFeatureBackend } = await import('@/live/featureRouter');
    const meta = await withFeatureBackend('messaging', {
      supabase: async () => { throw new Error('ICP chat required'); },
      icp: scoped => getLiveGroupMetadata(scoped, conversationId),
    }, { conversationId });
    switch (meta?.kind) {
      case "team":
        return `/messages/${conversationId}${suffix}`;
      case "club":
        return `/messages/club/${conversationId}${suffix}`;
      case "club_admin":
        return `/messages/club-admin/${conversationId}${suffix}`;
      case "group":
      case "competition":
        return `/groups/${conversationId}${suffix}`;
      case "direct":
        return `/messages/dm/${conversationId}${suffix}`;
      case "broadcast":
        return `/messages/broadcast${suffix}`;
      default:
        break;
    }
  } catch {
    // Metadata lookup failed (offline, canister error) — fall back to the
    // one shape we can recognise without it.
  }
  if (conversationId.startsWith("club-admin-")) {
    return `/messages/club-admin/${conversationId}${suffix}`;
  }
  // DM conversations are created as `dm-<n>` (see messaging_domain's
  // send_welcome_message / send_system_message) and have no group metadata,
  // so recognise the shape directly — otherwise welcome/support DM taps
  // landed back on the message list the user was already viewing.
  if (conversationId.startsWith("dm-")) {
    return `/messages/dm/${conversationId}${suffix}`;
  }
  return "/messages";
}

/**
 * Resolves the deep link for one ICP inbox notification. Mirrors (a subset
 * of) the Supabase `related_id`-based switch in AppHeader.tsx / NotificationsPage.tsx;
 * unmapped kinds fall back to the notifications inbox.
 */
export async function getIcpNotificationRoute(
  ctx: FeatureBackendContext,
  notification: IcpNotificationRouteInput,
): Promise<string> {
  const { kind, relatedId, club, messageId } = notification;
  if (kind === "nz_privacy_notice") return "/children";
  if (kind === "message_chat" || kind === "message_mention" || kind === "message_reply" || kind === "message_reaction") {
    const conversationId = club ?? relatedId;
    if (!conversationId) return "/messages";
    return resolveChatRoute(ctx, conversationId, messageId);
  }
  if (kind === "fee_reminder" || kind === "payment_reminder") return club ? `/pay-fees/${encodeURIComponent(club)}` : FALLBACK;
  if (kind === "role_assigned" || kind === "role_removed" || kind.startsWith("membership")) return "/roles";
  if (kind === "team_rejected" || kind === "guardian_added") return club ? `/clubs/${encodeURIComponent(club)}` : FALLBACK;
  if (kind.startsWith("join_request")) {
    return club ? `/clubs/${encodeURIComponent(club)}` : FALLBACK;
  }
  switch (kind) {
    case "points_awarded":
    case "early_rsvp_points":
    case "attendance_points":
    case "duty_points":
    case "reward_redeemed":
    case "reward_claimed":
    case "reward_available":
    case "player_of_match":
      return "/profile?section=points-history";
    case "leaderboard_update":
    case "streak_progress":
    case "streak_bonus":
    case "reward_proximity":
    case "reward_unlocked":
      return "/leaderboard";
  }
  if (opensPitchBoard(kind)) {
    const route = pitchNotificationRoute(kind, relatedId);
    if (route) return route;
    const groupId = kind === "pitch_board_substitution" ? /^event-group-([\w-]{1,240})$/.exec(relatedId ?? "")?.[1] : undefined;
    if (groupId) {
      try {
        const [{ getLiveEventGroup }, { withFeatureBackend }] = await Promise.all([
          import("@/live/features/events"), import("@/live/featureRouter"),
        ]);
        const group = await withFeatureBackend("events", {
          supabase: async () => null,
          icp: scoped => getLiveEventGroup(scoped, groupId),
        }, { eventGroupId: groupId });
        if (group) return pitchNotificationRoute(kind, relatedId + "\u001f" + group.event_id) ?? FALLBACK;
      } catch { /* Keep the inbox when the exact match is unavailable. */ }
    }
    return FALLBACK;
  }
  if (!relatedId) return FALLBACK;
  if (kind === "team_approved") return `/teams/${encodeURIComponent(relatedId)}`;
  if (kind === "competition_broadcast") return `/competitions/${encodeURIComponent(relatedId)}`;
  if (kind === "season_published" || kind === "season_archived") return club ? `/clubs/${encodeURIComponent(club)}/seasons/${encodeURIComponent(relatedId)}` : FALLBACK;
  if (kind.startsWith("pitch_board")) {
    const [board, match] = relatedId.split("\u001f");
    if (match) return `/events/${encodeURIComponent(match)}`;
    if (relatedId.startsWith("evt-")) return `/events/${encodeURIComponent(relatedId)}`;
    if (relatedId.startsWith("event-group-")) {
      const groupId = relatedId.slice("event-group-".length);
      try {
        const { getLiveEventGroup } = await import("@/live/features/events");
        const { withFeatureBackend } = await import("@/live/featureRouter");
        const group = await withFeatureBackend("events", {
          supabase: async () => { throw new Error("ICP event group required"); },
          icp: scoped => getLiveEventGroup(scoped, groupId),
        }, { eventGroupId: groupId });
        if (group) return `/events/${encodeURIComponent(group.event_id)}/groups/${encodeURIComponent(groupId)}/pitch`;
      } catch { return FALLBACK; }
      return FALLBACK;
    }
    return `/teams/${encodeURIComponent(board)}?pitchBoard=1`;
  }

  switch (kind) {
    case "pitch_board_full_time":
      return relatedId.startsWith("evt-") ? `/events/${encodeURIComponent(relatedId)}` : FALLBACK;
    case "photo_comment":
    case "comment_reply":
    case "comment_reaction":
      return `/media?photo=${encodeURIComponent(relatedId)}&comments=1`;
    case "photo_reaction":
    case "photo_uploaded":
      return `/media?photo=${encodeURIComponent(relatedId)}`;
    case "media_chat_photo_reminder":
      // Open the team chat where the photo was shared: its own photos carry
      // the "Add to gallery" action, so nothing needs re-picking.
      return `/messages/${encodeURIComponent(relatedId)}?gallery=1`;
    case "event_invite":
    case "event_cancelled":
    case "event_updated":
    case "event_reminder":
    case "event_view_reminder":
    case "event_note":
    case "event_points_reminder":
    case "duty_reminder":
    case "duty_assigned":
    case "duty_completed":
    case "rsvp":
    case "rsvp_update":
    case "rsvp_updated":
      return `/events/${relatedId}`;
    case "photo_prompt_reminder": {
      // related_id is the game event id — open that team's gallery with the
      // upload sheet, matching the Supabase tap handler.
      try {
        const { listLiveEvents } = await import("@/live/features/events");
        const { withFeatureBackend } = await import('@/live/featureRouter');
        const events = (await withFeatureBackend('events', {
          supabase: async () => [], icp: scoped => listLiveEvents(scoped),
        }, { eventId: relatedId })) as Array<{ id?: string; team_id?: [] | [string] }>;
        const ev = (events ?? []).find((e) => e?.id === relatedId);
        const team = ev && Array.isArray(ev.team_id) && ev.team_id.length > 0 ? ev.team_id[0] : null;
        if (team) return `/media?team=${team}&event=${relatedId}&upload=1`;
      } catch {
        // fall through to the plain upload sheet
      }
      return "/media?upload=1";
    }
    case "club_news":
      return `/news/${relatedId}`;
    case "club_invite":
    case "club_join":
      return `/clubs/${relatedId}`;
    case "invite_accepted":
    case "team_invite":
    case "team_join":
      return `/teams/${relatedId}`;
    default:
      return FALLBACK;
  }
}
