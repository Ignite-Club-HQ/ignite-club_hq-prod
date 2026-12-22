import { supabase } from "@/integrations/supabase/client";
import { withFeatureBackend } from "@/live/featureRouter";
import { getLiveClubHomeCountries, getLiveClubSubscription, getLiveClubWebsitePaymentActive, getLiveTeam, getLiveTeamSubscription, listLiveTeams } from "@/live/features/club";
import { fetchLiveCallerIapPro, liveHasAnyPro } from "@/live/features/proAccess";
import { getLiveMyRoleGrants } from "@/live/features/membership";

export type AdPlacementAccess = "free" | "pro" | "blocked";
const subscriptionFlags = "is_pro,is_pro_football,admin_pro_override,admin_pro_football_override,is_trial";
type Subscription = NonNullable<Parameters<typeof liveHasAnyPro>[0]> & { is_trial?: boolean | null };

function isProSubscription(subscription: Subscription | null | undefined) {
  return !!subscription?.is_trial || liveHasAnyPro(subscription);
}

async function getLegacyMembership(account: string) {
  const roles = await supabase.from("user_roles").select("club_id,team_id").eq("user_id", account);
  if (roles.error) throw roles.error;
  const teamIds = [...new Set(roles.data.flatMap((role) => role.team_id ? [role.team_id] : []))];
  const clubIds = new Set(roles.data.flatMap((role) => role.club_id ? [role.club_id] : []));
  if (teamIds.length) {
    const teams = await supabase.from("teams").select("id,club_id").in("id", teamIds);
    if (teams.error) throw teams.error;
    if (teams.data.length !== teamIds.length) return [];
    for (const team of teams.data) if (team.club_id) clubIds.add(team.club_id);
  }
  return [...clubIds];
}

async function readLegacyClubAdAccess(account: string, clubId: string, teamId: string | null, clubIds?: string[]): Promise<AdPlacementAccess> {
  if (!(clubIds ?? await getLegacyMembership(account)).includes(clubId)) return "blocked";
  const activeTeams = supabase.from("teams").select("id,is_pro").eq("club_id", clubId)
    .eq("lifecycle_status", "active").eq("is_archived", false).eq("is_shell", false).is("deleted_at", null);
  const [club, teams] = await Promise.all([
    supabase.from("club_subscriptions").select(subscriptionFlags).eq("club_id", clubId).maybeSingle(),
    teamId ? activeTeams.eq("id", teamId) : activeTeams,
  ]);
  if (club.error) throw club.error;
  if (teams.error) throw teams.error;
  if (teamId && !teams.data.some(team => team.id === teamId)) return "blocked";
  if (isProSubscription(club.data)) return "pro";
  // A mixed club feed must stay ad-free without granting club-level sponsorship for Team Pro.
  const paidTeamAccess = teamId ? "pro" : "blocked";
  if (teams.data.some(team => team.is_pro)) return paidTeamAccess;
  if (!teams.data.length) return "blocked";
  const subscriptions = await supabase.from("team_subscriptions").select(subscriptionFlags)
    .in("team_id", teams.data.map((team) => team.id));
  if (subscriptions.error) throw subscriptions.error;
  return subscriptions.data.some(isProSubscription) ? paidTeamAccess : "blocked";
}

async function readClubAdAccess(account: string, clubId: string, teamId: string | null, clubIds?: string[]): Promise<AdPlacementAccess> {
  return withFeatureBackend("membership", {
    supabase: () => readLegacyClubAdAccess(account, clubId, teamId, clubIds),
    icp: async (ctx) => {
      if (ctx.identity.getPrincipal().toText() !== account) return "blocked";
      const [club, teams, roles] = await Promise.all([
        getLiveClubSubscription(ctx, clubId),
        teamId ? getLiveTeam(ctx, teamId) : listLiveTeams(ctx, clubId),
        getLiveMyRoleGrants(ctx),
      ]);
      const activeTeams = teams.filter(team => team.club_id === clubId && team.is_active
        && !team.archived && !team.is_shell && team.deleted_at_ms.length === 0);
      if (teamId && !activeTeams.some(team => team.id === teamId)) return "blocked";
      if (!roles.some(role => role.club[0] === clubId || activeTeams.some(team => team.id === role.team[0]))) {
        return "blocked";
      }
      if (isProSubscription(club) || (club && club.plan !== "free")) return "pro";
      const [iap, subscriptions] = await Promise.all([
        fetchLiveCallerIapPro(ctx),
        Promise.all(activeTeams.map((team) => getLiveTeamSubscription(ctx, team.id))),
      ]);
      if (iap) return "pro";
      const hasPaidTeam = subscriptions.some(isProSubscription);
      if (teamId && hasPaidTeam) return "pro";
      const websitePaid = await getLiveClubWebsitePaymentActive(ctx, clubId).catch(() => null);
      if (websitePaid === true) return "pro";
      if (websitePaid !== false || hasPaidTeam) return "blocked";
      const countries = await getLiveClubHomeCountries(ctx, [clubId]);
      return countries[clubId] === "AU" ? "free" : "blocked";
    },
  }, { clubId });
}

/** Only known Free contexts can serve a commercial ad. Mixed club feeds must protect all represented clubs. */
export async function readAdPlacementAccess(account: string, clubId: string | null, teamId: string | null = null): Promise<AdPlacementAccess> {
  if (clubId) return readClubAdAccess(account, clubId, teamId);
  if (teamId) return "blocked";

  const clubs = await withFeatureBackend("membership", {
    supabase: () => getLegacyMembership(account),
    icp: async (ctx) => {
      if (ctx.identity.getPrincipal().toText() !== account) return [];
      const roles = await getLiveMyRoleGrants(ctx);
      if (roles.some((role) => role.team[0] && !role.club[0])) return [];
      return [...new Set(roles.flatMap((role) => role.club))];
    },
  }, { shared: "person" });
  if (!clubs.length) return "blocked";
  const results = await Promise.all(clubs.map(id => readClubAdAccess(account, id, null, clubs)));
  if (results.includes("pro")) return "pro";
  return results.every(access => access === "free") ? "free" : "blocked";
}
