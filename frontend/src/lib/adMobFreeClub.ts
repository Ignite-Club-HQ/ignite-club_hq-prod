import { supabase } from "@/integrations/supabase/client";
import { withFeatureBackend } from "@/live/featureRouter";
import { getLiveClubSubscription, getLiveTeamSubscription, listLiveTeams } from "@/live/features/club";
import { fetchLiveCallerIapPro, liveHasAnyPro } from "@/live/features/proAccess";
import { getLiveMyRoleGrants } from "@/live/features/membership";

const subscriptionFlags = "is_pro,is_pro_football,admin_pro_override,admin_pro_football_override,is_trial";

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

async function confirmLegacyFreeClub(account: string, clubId: string) {
  const [membership, club, teams] = await Promise.all([
    getLegacyMembership(account),
    supabase.from("club_subscriptions").select(subscriptionFlags).eq("club_id", clubId).maybeSingle(),
    supabase.from("teams").select("id,is_pro").eq("club_id", clubId)
      .eq("lifecycle_status", "active").eq("is_archived", false).eq("is_shell", false).is("deleted_at", null),
  ]);
  if (club.error) throw club.error;
  if (teams.error) throw teams.error;
  if (!membership.includes(clubId) || liveHasAnyPro(club.data) || club.data?.is_trial
    || teams.data.some((team) => team.is_pro)) return false;
  if (teams.data.length === 0) return true;
  const subscriptions = await supabase.from("team_subscriptions").select(subscriptionFlags)
    .in("team_id", teams.data.map((team) => team.id));
  if (subscriptions.error) throw subscriptions.error;
  return subscriptions.data.every((sub) => !sub.is_trial && !liveHasAnyPro(sub));
}

async function confirmFreeClub(account: string, clubId: string) {
  return withFeatureBackend("membership", {
    supabase: () => confirmLegacyFreeClub(account, clubId),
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
      if (!roles.some((role) => role.club[0] === clubId || activeTeams.some((team) => team.id === role.team[0]))) {
        return false;
      }
      const [iap, subscriptions] = await Promise.all([
        fetchLiveCallerIapPro(ctx),
        Promise.all(activeTeams.map((team) => getLiveTeamSubscription(ctx, team.id))),
      ]);
      return !iap && subscriptions.every((sub) => !sub?.is_trial && !liveHasAnyPro(sub));
    },
  }, { clubId });
}

export async function confirmAdMobFreeScope(account: string, clubId: string | null): Promise<boolean> {
  if (clubId) return confirmFreeClub(account, clubId);

  const clubs = await withFeatureBackend("membership", {
    supabase: () => getLegacyMembership(account),
    icp: async (ctx) => {
      if (ctx.identity.getPrincipal().toText() !== account) return [];
      const roles = await getLiveMyRoleGrants(ctx);
      if (roles.some((role) => role.team[0] && !role.club[0])) return [];
      return [...new Set(roles.flatMap((role) => role.club))];
    },
  }, { shared: "person" });
  if (!clubs.length) return false;
  const results = await Promise.all(clubs.map((id) => confirmFreeClub(account, id)));
  return results.every(Boolean);
}
