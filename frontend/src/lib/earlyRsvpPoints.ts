import { supabase } from "@/integrations/supabase/client";
import { differenceInDays, parseISO } from "date-fns";
import { recordPointsHistory } from "@/lib/pointsHistory";
import { checkRewardThreshold } from "@/lib/rewardThresholdCheck";
import { sendGamificationNotification } from "@/lib/gamificationNotify";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";

const EARLY_RSVP_DAYS_THRESHOLD = 3;
const EARLY_RSVP_POINTS = 5;

interface AwardEarlyRsvpPointsParams {
  userId: string;
  childId?: string | null;
  eventDate: string;
  rsvpId: string;
  clubId: string;
  clubName: string;
}

/**
 * Awards 5 reward points to a user if they RSVP "going" at least 3 days before the event.
 * Uses the early_rsvp_points_awarded flag on the RSVP row to prevent re-awards.
 * Returns true if points were awarded, false otherwise.
 */
export async function awardEarlyRsvpPoints({
  userId,
  childId,
  eventDate,
  rsvpId,
  clubId,
  clubName,
}: AwardEarlyRsvpPointsParams): Promise<boolean> {
  try {
    // ICP records the canonical RSVP and its award job in the same canister update.
    if (resolveAuthBackend() === "icp" || isFeatureRoutedToIcp("points")) return false;
    const { data: clubSub } = await supabase
      .from("club_subscriptions")
      .select("is_pro, is_pro_football, admin_pro_override, admin_pro_football_override, disable_points_system")
      .eq("club_id", clubId)
      .maybeSingle();
    const hasPro = clubSub?.is_pro || clubSub?.is_pro_football ||
      clubSub?.admin_pro_override || clubSub?.admin_pro_football_override;
    if (!hasPro || clubSub?.disable_points_system) return false;

    // Check if event is at least 3 days away
    const eventDateParsed = parseISO(eventDate);
    const now = new Date();
    const daysUntilEvent = differenceInDays(eventDateParsed, now);

    if (daysUntilEvent < EARLY_RSVP_DAYS_THRESHOLD) {
      return false;
    }

    const { data: rsvp } = await supabase.from("rsvps")
      .select("early_rsvp_points_awarded").eq("id", rsvpId).single();
    if (rsvp?.early_rsvp_points_awarded) return false;

    const { data: updatedRsvp, error: markError } = await supabase.from("rsvps")
      .update({ early_rsvp_points_awarded: true })
      .eq("id", rsvpId).eq("early_rsvp_points_awarded", false).select("id").maybeSingle();
    if (markError || !updatedRsvp) return false;

    const { data: newPoints, error: updateError } = childId
      ? await supabase.rpc("increment_child_ignite_points" as any, {
        _child_id: childId, _amount: EARLY_RSVP_POINTS, _club_id: clubId,
      })
      : await supabase.rpc("increment_ignite_points", {
        _user_id: userId, _amount: EARLY_RSVP_POINTS, _club_id: clubId,
      });
    if (updateError) {
      console.error("Failed to award early RSVP points:", updateError);
      await supabase.from("rsvps").update({ early_rsvp_points_awarded: false }).eq("id", rsvpId);
      return false;
    }
    const balanceAfter = (newPoints as number | null) ?? 0;
    const previousPoints = balanceAfter - EARLY_RSVP_POINTS;

    await recordPointsHistory({
      userId,
      childId: childId || undefined,
      clubId,
      amount: EARLY_RSVP_POINTS,
      balanceAfter,
      sourceType: 'early_rsvp',
      sourceId: rsvpId,
      description: `Early RSVP bonus (${daysUntilEvent} days before event)`,
    });

    const { data: clubData } = await supabase.from("clubs")
      .select("points_display_name").eq("id", clubId).single();
    const pointsName = clubData?.points_display_name || "reward points";

    // Create notification (always notify the parent user) — routed to the
    // active notifications backend.
    await sendGamificationNotification({
      userId,
      clubId,
      kind: "early_rsvp_points",
      message: `🎯 Early bird bonus! ${childId ? 'Your child' : 'You'} earned +${EARLY_RSVP_POINTS} ${pointsName} for RSVPing ${daysUntilEvent} days before the event. Keep it up!`,
      dedupHours: 0,
    });

    // Check reward threshold — always notify the parent account, so pass
    // userId in both backends (childId-only lookups are Supabase-only).
    const rewardName = await checkRewardThreshold({
      userId,
      childId: childId || undefined,
      clubId,
      previousPoints,
      newPoints: balanceAfter,
    });

    // Send email notification (fire and forget). Points email is not one of
    // the approved Supabase exceptions for ICP sessions, so it stays off
    // when points are routed to the canister.
    supabase.functions.invoke("send-points-notification-email", {
      body: {
        recipientUserId: userId,
        pointsAwarded: EARLY_RSVP_POINTS,
        reason: "Early RSVP bonus",
        totalPoints: balanceAfter,
        clubName,
        rewardUnlocked: !!rewardName,
        rewardName,
      },
    }).catch((err) => console.error("Failed to send points email:", err));

    return true;
  } catch (error) {
    console.error("Error in awardEarlyRsvpPoints:", error);
    return false;
  }
}
