import { supabase } from "@/integrations/supabase/client";
import { withFeatureBackend } from "@/live/featureRouter";
import { withReadDeadline } from "@/live/readDeadline";

interface PlayerOfMatchAssignment {
  id: string;
  event_id: string;
  user_id: string | null;
  child_id: string | null;
  points: number | null;
  points_awarded: boolean;
  profiles: { display_name?: string | null; avatar_url?: string | null } | null;
  children: { id: string; name: string | null } | null;
}

export function playerOfMatchAssignmentKey(
  eventId: string | undefined, clubId: string | null | undefined,
  viewerId: string | undefined, isIcp: boolean,
) {
  return ["player-of-match", eventId, "assignment", viewerId, isIcp, clubId ?? null] as const;
}

/** The event page and its award card share the same caller- and club-scoped read.
 * Names continue to use the existing authorized readers; no persistent cache.
 */
export async function readPlayerOfMatchAssignment(
  eventId: string, clubId: string | null | undefined, isIcp: boolean, signal?: AbortSignal,
) {
  return withReadDeadline(withFeatureBackend<PlayerOfMatchAssignment | null>("events", {
    supabase: async () => {
      if (isIcp) throw new Error("Secure event assignment read required");
      const { data, error } = await supabase.from("player_of_match").select("*")
        .eq("event_id", eventId).maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const { selectCachedProfileById } = await import("@/lib/profileCache");
      const [profile, child] = await Promise.all([
        data.user_id ? selectCachedProfileById(data.user_id).then(({ data }) => data) : null,
        data.child_id ? supabase.from("children").select("id, name")
          .eq("id", data.child_id).maybeSingle().then(({ data }) => data) : null,
      ]);
      return { ...data, profiles: profile, children: child };
    },
    icp: async (ctx) => {
      const { getLiveGameResult } = await import("@/live/features/events");
      const [row] = await getLiveGameResult(ctx, eventId);
      const refs = row?.mvp_player_id;
      const mvpRef = Array.isArray(refs) && typeof refs[0] === "string" ? refs[0] : null;
      if (!mvpRef) return null;
      const isChild = mvpRef.startsWith("child:");
      const rawId = isChild ? mvpRef.slice(6) : mvpRef.startsWith("user:") ? mvpRef.slice(5) : mvpRef;
      // The result reader already resolves the authorized MVP name. Leave
      // missing names unset so the card can reuse authorized roster names.
      const name = row?.mvp_player_name?.[0] ?? null;
      return {
        id: eventId, event_id: eventId,
        user_id: isChild ? null : rawId, child_id: isChild ? rawId : null,
        points: 0, points_awarded: false,
        profiles: isChild ? null : { display_name: name, avatar_url: null },
        children: isChild ? { id: rawId, name } : null,
      };
    },
  }, clubId ? { clubId } : { eventId }), "Player of the Match details", 30_000, signal);
}
