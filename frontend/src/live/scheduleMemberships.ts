import { readContentInScope } from "./contentRouting";
import { memberLists } from "./featureScopes";
import type { FeatureBackendContext } from "./featureRouter";
import { readMembershipInScope } from "./membershipRouting";
import { getLiveTeam, listMyLiveOwnChildren } from "./features/club";
import { getLiveMyRoleGrants } from "./features/membership";
import { withReadDeadline } from "./readDeadline";

/** Schedule includes verified child assignments as well as personal team roles. */
export async function readIcpScheduleMemberships(ctx: FeatureBackendContext) {
  // Use current guardian links rather than inspecting one roster per event.
  // A family read failure must not hide the caller's own club or team grants.
  const childrenRead = withReadDeadline(
    readContentInScope(ctx, "membership", memberLists, listMyLiveOwnChildren), "Schedule children",
  ).catch(() => []);
  const grants = await withReadDeadline(getLiveMyRoleGrants(ctx), "Schedule memberships");
  const roles = grants.map(grant => ({
    club_id: grant.club[0] ?? null,
    team_id: grant.team[0] ?? null,
    role: grant.role,
  }));
  const clubIds = new Set(grants.flatMap(grant => grant.club));
  const teamIds = new Set(grants.flatMap(grant => grant.team));
  const teamIdsWithClub = new Set(grants.flatMap(grant => grant.club.length ? grant.team : []));
  const children = await childrenRead;
  const teamsToResolve = [...new Set([...teamIds, ...children.flatMap(child => child.teams)])]
    .filter(teamId => !teamIdsWithClub.has(teamId));
  await Promise.all(teamsToResolve.map(async teamId => {
    const [team] = await withReadDeadline(
      readMembershipInScope(ctx, { teamId }, scoped => getLiveTeam(scoped, teamId)), "Schedule team",
    ).catch(() => []);
    if (!team || team.deleted_at_ms.length || !team.club_id) return;
    teamIds.add(teamId);
    clubIds.add(team.club_id);
  }));
  return {
    roles,
    teamIds: [...teamIds],
    clubIds: [...clubIds],
    clubAdminClubIds: [...new Set(grants.flatMap(grant =>
      grant.role === "club_admin" || grant.role === "app_admin" ? grant.club : []))],
    leagueAdminClubIds: [...new Set(grants.flatMap(grant =>
      grant.role === "league_admin" || grant.role === "app_admin" ? grant.club : []))],
    miniLeagueIds: [] as string[],
    isAppAdmin: grants.some(grant => grant.role === "app_admin"),
  };
}
