/** Presentation only: staff roles must not be hidden behind an existing player role. */
export function primaryTeamMemberRole(roles: readonly { role: string }[]): string {
  const priority = ['app_admin', 'club_admin', 'team_admin', 'coach', 'parent', 'player', 'basic_user'];
  return priority.find(role => roles.some(grant => grant.role === role)) ?? 'basic_user';
}

export function countPrimaryAdultPlayers(members: readonly { roles: readonly { role: string }[] }[]): number {
  return members.filter(member => primaryTeamMemberRole(member.roles) === 'player').length;
}