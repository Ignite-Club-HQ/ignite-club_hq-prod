/** Membership-only grants keep a person on the roster, but are not role badges. */
export function assignedMemberRoles<T extends { role: string }>(roles: readonly T[]): T[] {
  return roles.filter(({ role }) => Boolean(role.trim()) && role !== "member" && role !== "basic_user");
}