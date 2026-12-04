import { writeOnce } from "@/live/clubScope";
import { supabase } from "@/integrations/supabase/client";
import { recordPointsHistory } from "@/lib/pointsHistory";
import { checkRewardThreshold } from "@/lib/rewardThresholdCheck";
import { sendGamificationNotification } from "@/lib/gamificationNotify";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";
import { withFeatureBackend } from "@/live/featureRouter";
import {
  awardLivePointsOnce,
  getLiveEngagementStreak,
  listLiveClubRewards,
  subjectForUser,
} from "@/live/features/points";

/**
 * Gamification helpers that run after engagement points are awarded.
 * All functions are fire-and-forget safe.
 *
 * Every read/write is routed: the points branch talks to club_points_domain
 * (or the Supabase RPCs), and every notification goes through
 * sendGamificationNotification, which routes to notification_queue under
 * ICP. Nothing here may touch Supabase for an Internet Identity principal.
 */

type EngagementAction = 'chat_message' | 'photo_upload' | 'photo_comment';

// ── Actionable nudge messages ──────────────────────────────────────
const NUDGE_MAP: Record<EngagementAction, string[]> = {
  chat_message: [
    'Upload a photo for 2 more pts 📸',
    'Comment on a photo for +1 pt 💬',
  ],
  photo_upload: [
    'Chat with your team for +1 pt 💬',
    'Comment on other photos for +1 pt each 💬',
  ],
  photo_comment: [
    'Upload a photo for 2 pts 📸',
    'Send a team message for +1 pt 💬',
  ],
};

function getActionableNudge(action: EngagementAction): string {
  const nudges = NUDGE_MAP[action];
  return nudges[Math.floor(Math.random() * nudges.length)];
}

/**
 * Builds a rich notification message with points earned + actionable nudge
 */
export function buildEngagementNotification(
  action: EngagementAction,
  points: number,
): string {
  const BASE_MAP: Record<EngagementAction, string> = {
    chat_message: `⭐ +${points} reward point for chat engagement!`,
    photo_upload: `📸 +${points} reward points for uploading a photo!`,
    photo_comment: `💬 +${points} reward point for commenting on a photo!`,
  };

  const nudge = getActionableNudge(action);
  return `${BASE_MAP[action]} ${nudge}`;
}

/**
 * Sends the existing email-mode leaderboard alert. ICP records changes
 * to rank when the corresponding points ledger entry is committed.
 */
export async function checkLeaderboardPosition({
  userId,
  clubId,
}: {
  userId: string;
  clubId: string;
}): Promise<void> {
  try {
    if (resolveAuthBackend() === "icp" || isFeatureRoutedToIcp("points")) return;
    const { data } = await supabase.rpc("get_user_leaderboard_rank", { _user_id: userId, _club_id: clubId });
    const rank = (data ?? 0) as number;

    if (!rank || rank <= 0) return;

    // Only notify for top 20 positions (meaningful leaderboard territory)
    if (rank > 20) return;

    const suffix = rank === 1 ? 'st' : rank === 2 ? 'nd' : rank === 3 ? 'rd' : 'th';
    const emoji = rank <= 3 ? '🏆' : rank <= 10 ? '🔥' : '📈';

    await sendGamificationNotification({
      userId,
      clubId,
      kind: "leaderboard_update",
      message: `${emoji} You're now #${rank}${suffix} on the leaderboard! Keep going!`,
      dedupHours: 24,
    });
  } catch (error) {
    console.error("Error checking leaderboard position:", error);
  }
}

/**
 * Checks the weekly engagement streak. ICP independently verifies the streak
 * and week and records the bonus once alongside its ledger receipt.
 */
export async function checkEngagementStreak({
  userId,
  clubId,
}: {
  userId: string;
  clubId: string;
}): Promise<void> {
  try {
    const { streak, canAward } = await withFeatureBackend("points", {
      supabase: async () => {
        const { data: streakData } = await supabase.rpc('get_engagement_streak', {
          _user_id: userId,
          _club_id: clubId,
        });
        const s = (streakData ?? 0) as number;
        if (s < 3) return { streak: s, canAward: false };
        const bonus = s >= 7 ? 5 : s >= 5 ? 3 : 2;
        const { data: awarded } = await supabase.rpc('try_award_streak_bonus', {
          _user_id: userId,
          _club_id: clubId,
          _streak_length: s,
          _bonus_points: bonus,
        });
        return { streak: s, canAward: !!awarded };
      },
      icp: async (ctx) => {
        // The canister computes the streak (consecutive UTC days ending
        // today or yesterday) — same contract as the Supabase RPC.
        const s = await getLiveEngagementStreak(ctx, clubId, userId);
        if (s < 3) return { streak: s, canAward: false };
        return { streak: s, canAward: s >= 3 };
      },
    }, { clubId });

    if (!streak) return;

    // Determine bonus tier
    let bonusPoints = 0;
    let streakLabel = '';

    if (streak >= 7) {
      bonusPoints = 5;
      streakLabel = '7-day';
    } else if (streak >= 5) {
      bonusPoints = 3;
      streakLabel = '5-day';
    } else if (streak >= 3) {
      bonusPoints = 2;
      streakLabel = '3-day';
    } else {
      // No bonus yet — send motivation if streak is 2
      if (streak === 2) {
        await sendGamificationNotification({
          userId,
          clubId,
          kind: "streak_progress",
          message: "🔥 2-day streak! Come back tomorrow for bonus points!",
          dedupHours: 24,
        });
      }
      return;
    }

    if (!canAward) return; // Already awarded this week

    // Increment points — scoped to the club
    const balanceAfter = await withFeatureBackend("points", {
      supabase: async () => {
        const { data: newPoints } = await (supabase.rpc as any)('increment_ignite_points', {
          _user_id: userId,
          _amount: bonusPoints,
          _club_id: clubId,
        });
        const balance = newPoints || 0;

        // Record history
        await recordPointsHistory({
          userId,
          clubId,
          amount: bonusPoints,
          balanceAfter: balance,
          sourceType: 'weekly_chat_streak',
          description: `🔥 ${streakLabel} engagement streak bonus!`,
        });

        return balance;
      },
      icp: async (ctx) => {
        // `award_points` records the matching history entry atomically —
        // do not also call recordPointsHistory here (it no-ops on this
        // branch anyway, see live/features/points.ts doc comment).
        // Scope the dedup to the ISO week (not the streak length) so the
        // once-per-week rule survives a longer streak next week.
        const now = new Date();
        const mondayOffset = (now.getUTCDay() + 6) % 7;
        const weekStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - mondayOffset);
        const entry = await awardLivePointsOnce(
          ctx,
          clubId,
          subjectForUser(userId),
          'weekly_chat_streak',
          `week:${weekStartMs}`,
          bonusPoints,
          `🔥 ${streakLabel} engagement streak bonus!`,
          `week:${weekStartMs}`,
        );
        return entry.balance_after;
      },
    }, writeOnce({ clubId }));

    // Send notification
    await sendGamificationNotification({
      userId,
      clubId,
      kind: "streak_bonus",
      message: `🔥 ${streakLabel} streak! +${bonusPoints} bonus reward points!`,
      dedupHours: 0,
    });

    // Check reward thresholds
    checkRewardThreshold({
      userId,
      clubId,
      previousPoints: balanceAfter - bonusPoints,
      newPoints: balanceAfter,
    }).catch(() => {});
  } catch (error) {
    console.error("Error checking engagement streak:", error);
  }
}

/**
 * Checks if user is close to unlocking a reward and sends a proximity alert.
 * Triggers when within 20% of a reward threshold.
 */
export async function checkRewardProximity({
  userId,
  clubId,
  currentPoints,
}: {
  userId: string;
  clubId: string;
  currentPoints: number;
}): Promise<void> {
  try {
    // Find the next reward above current points
    const rewards = await withFeatureBackend("points", {
      supabase: async () => {
        const { data } = await supabase
          .from("club_rewards")
          .select("id, name, points_required")
          .eq("club_id", clubId)
          .eq("is_active", true)
          .neq("reward_type", "player_of_match")
          .gt("points_required", currentPoints)
          .order("points_required", { ascending: true })
          .limit(1);
        return (data ?? []) as { id: string; name: string; points_required: number }[];
      },
      icp: async (ctx) => {
        const all = await listLiveClubRewards(ctx, clubId, null, true);
        return all
          .filter((r) => r.reward_type !== "player_of_match" && r.points_required > currentPoints)
          .sort((a, b) => a.points_required - b.points_required)
          .slice(0, 1)
          .map((r) => ({ id: r.id, name: r.name, points_required: r.points_required }));
      },
    }, { clubId });

    if (!rewards || rewards.length === 0) return;

    const nextReward = rewards[0];
    const pointsNeeded = nextReward.points_required - currentPoints;
    const threshold = Math.ceil(nextReward.points_required * 0.2);

    // Only alert if within 20% of the reward
    if (pointsNeeded > threshold) return;

    await sendGamificationNotification({
      userId,
      clubId,
      kind: "reward_proximity",
      message: `🎁 Only ${pointsNeeded} points from unlocking "${nextReward.name}"! Keep engaging!`,
      relatedId: nextReward.id,
      dedupRelatedId: nextReward.id,
      dedupHours: 48,
      dedupBodyMatch: nextReward.name,
    });
  } catch (error) {
    console.error("Error checking reward proximity:", error);
  }
}
