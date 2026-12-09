import { withFeatureBackend } from "@/live/featureRouter";
import { getLiveClubSubscription, getLiveTeamSubscription, listLiveTeams } from "@/live/features/club";
import { fetchLiveCallerIapPro, liveHasAnyPro } from "@/live/features/proAccess";
import { getLiveMyRoleGrants } from "@/live/features/membership";

export async function confirmOneTeamFreeClub(account: string, clubId: string) {
  return withFeatureBackend("membership", {
    supabase: () => false,
    icp: async (ctx) => {
      if (ctx.identity.getPrincipal().toText() !== account) return false;
      const [club, teams, roles] = await Promise.all([
        getLiveClubSubscription(ctx, clubId),
        listLiveTeams(ctx, clubId),
        getLiveMyRoleGrants(ctx),
      ]);
      if (club && (club.plan !== "free" || club.is_trial || liveHasAnyPro(club))) return false;
      const activeTeams = teams.filter((team) => team.is_active && !team.archived
        && !team.is_shell && team.deleted_at_ms.length === 0);
      const [team] = activeTeams;
      if (activeTeams.length !== 1 || !roles.some((grant) => grant.club[0] === clubId
        || grant.team[0] === team.id)) return false;
      const [subscription, iap] = await Promise.all([
        getLiveTeamSubscription(ctx, team.id),
        fetchLiveCallerIapPro(ctx),
      ]);
      return !iap && !subscription?.is_trial && !liveHasAnyPro(subscription);
    },
  }, { clubId });
}
