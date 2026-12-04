import { describe, expect, it } from "vitest";
import type { FeatureBackendContext } from "@/live/featureRouter";
import { getIcpNotificationRoute } from "./icpNotificationRoute";

const ctx = {} as FeatureBackendContext;
describe("ICP rewards notification navigation", () => {
  it.each(["points_awarded", "early_rsvp_points", "attendance_points", "duty_points", "reward_claimed", "reward_redeemed", "player_of_match"])(
    "opens points history for %s without a related ID",
    async kind => expect(await getIcpNotificationRoute(ctx, { kind, relatedId: null, club: "club", messageId: null }))
      .toBe("/profile?section=points-history"),
  );
  it.each(["leaderboard_update", "streak_progress", "streak_bonus", "reward_proximity", "reward_unlocked"])(
    "opens the leaderboard for %s without a related ID",
    async kind => expect(await getIcpNotificationRoute(ctx, { kind, relatedId: null, club: "club", messageId: null })).toBe("/leaderboard"),
  );
});
