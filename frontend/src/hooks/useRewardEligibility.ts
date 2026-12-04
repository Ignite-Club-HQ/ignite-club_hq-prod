import { useQuery } from "@tanstack/react-query";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { withFeatureBackend } from "@/live/featureRouter";
import { getLiveRewardEligibility } from "@/live/features/points";

export function useRewardEligibility(userId: string | undefined, reward: { id: string; club_id: string } | null, childIds: string[]) {
  const isIcp = resolveAuthBackend() === "icp";
  const query = useQuery({
    queryKey: ["reward-eligibility", userId, reward?.club_id, reward?.id, childIds],
    enabled: isIcp && !!userId && !!reward,
    staleTime: 0,
    queryFn: () => {
      if (!reward) throw new Error("Reward unavailable");
      return withFeatureBackend("points", {
        supabase: () => { throw new Error("Internet Identity required"); },
        icp: (ctx) => getLiveRewardEligibility(ctx, reward.club_id, reward.id, childIds),
      }, { clubId: reward.club_id });
    },
  });
  return { isIcp, ...query };
}
