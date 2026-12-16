import { withFeatureBackend } from "@/live/featureRouter";
import { getListedLiveEvent, getLiveEventRosterDetailed, EVENT_ROSTER_READ_DEADLINE_MS } from "@/live/features/events";
import { withReadDeadline } from "@/live/readDeadline";
import { hydrateRsvpDisplayProfiles } from "./rsvpDisplayProfiles";

type Viewer = { id: string; profile?: { display_name?: string | null; avatar_url?: string | null } | null };

/** Same authorized read for the navigation prefetch and mounted detail page.
 * No separate completed roster cache: TanStack Query owns the existing RSVP
 * key, and the domain client only shares active canister reads. */
export function readEventAttendance(eventId: string, viewer: Viewer | undefined, clubId?: string, signal?: AbortSignal) {
  const knownClub = clubId ?? getListedLiveEvent(eventId)?.club_id;
  const read = withFeatureBackend("events", {
    supabase: async () => null,
    icp: async ctx => {
      // A delayed navigation prefetch must never run under a different account.
      if (viewer && ctx.identity.getPrincipal().toText() !== viewer.id.replace(/^principal:/, "")) {
        throw new Error("Attendance viewer changed");
      }
      const roster = await getLiveEventRosterDetailed(ctx, eventId);
      const rows = roster.rsvps.map(({ rsvp }) => {
        const childId = rsvp.child_id[0] ?? null;
        return {
          id: `${eventId}:${rsvp.account_id}:${childId ?? "self"}`,
          event_id: eventId,
          user_id: rsvp.account_id,
          child_id: childId,
          status: rsvp.state,
          notes: rsvp.notes || null,
          source: "user",
          profiles: null,
          children: null,
          mini_league_players: null,
        };
      });
      return hydrateRsvpDisplayProfiles(rows, [], viewer ? { id: viewer.id, profile: viewer.profile } : undefined);
    },
  }, knownClub ? { clubId: knownClub } : { eventId });
  return withReadDeadline(read, "Attendance", EVENT_ROSTER_READ_DEADLINE_MS, signal);
}
