import { writeOnce } from "@/live/clubScope";
import { withFeatureBackend } from "@/live/featureRouter";
import { fulfillLiveRedemption, redeemLiveReward, subjectForChild, subjectForUser } from "@/live/features/points";

export function redeemClubReward(input: {
  clubId: string;
  rewardId: string;
  childId: string | null;
  requestId: string;
}, redeemEmailReward: () => Promise<unknown>) {
  return withFeatureBackend<unknown>("points", {
    supabase: redeemEmailReward,
    icp: (ctx) => redeemLiveReward(ctx, input.clubId,
      input.childId ? subjectForChild(input.childId) : subjectForUser(ctx.identity.getPrincipal().toText()),
      input.rewardId, input.requestId),
  }, writeOnce({ clubId: input.clubId }));
}

export function claimClubReward(clubId: string, redemptionId: string, claimEmailReward: () => Promise<unknown>) {
  return withFeatureBackend<unknown>("points", {
    supabase: claimEmailReward,
    icp: (ctx) => fulfillLiveRedemption(ctx, redemptionId),
  }, writeOnce({ clubId }));
}
