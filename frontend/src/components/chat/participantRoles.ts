// Highest-privilege first. App admin sinks to the end (internal-only).
export const ROLE_PRIORITY: string[] = [
  "club_admin",
  "league_admin",
  "committee_member",
  "team_admin",
  "coach",
  "parent",
  "player",
  "basic_user",
  "app_admin",
];

export interface ParticipantRoleGrant {
  account_id: string;
  role: string;
  team?: string | null;
}

/**
 * One account can hold several grants (club admin, team admin, app admin…).
 * Pick the one shown next to the name: grants for this team first in team
 * chats, club-wide grants first elsewhere, then the highest-privilege role.
 * Never "last grant wins", which showed a minor team role for club admins.
 */
export function primaryRolesByAccount(
  grants: readonly ParticipantRoleGrant[],
  teamId?: string | null,
): Map<string, string> {
  const best = new Map<string, { role: string; score: number }>();
  for (const grant of grants) {
    const teamGrant = !!grant.team;
    const relevance = teamId
      ? grant.team === teamId ? 0 : teamGrant ? 2 : 1
      : teamGrant ? 1 : 0;
    const index = ROLE_PRIORITY.indexOf(grant.role);
    const score = relevance * 1000 + (index < 0 ? 999 : index);
    const current = best.get(grant.account_id);
    if (!current || score < current.score) best.set(grant.account_id, { role: grant.role, score });
  }
  return new Map([...best].map(([id, value]) => [id, value.role]));
}
