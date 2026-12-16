const ROLE_BADGE_CLASSES: Record<string, string> = {
  app_admin: "bg-red-500/10 text-red-700 border-red-500/30 dark:bg-red-500/15 dark:text-red-300",
  club_admin: "bg-purple-500/10 text-purple-700 border-purple-500/30 dark:bg-purple-500/15 dark:text-purple-300",
  team_admin: "bg-blue-500/10 text-blue-700 border-blue-500/30 dark:bg-blue-500/15 dark:text-blue-300",
  coach: "bg-emerald-500/10 text-emerald-700 border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
  committee_member: "bg-violet-500/10 text-violet-700 border-violet-500/30 dark:bg-violet-500/15 dark:text-violet-300",
  player: "bg-amber-500/10 text-amber-800 border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300",
  parent: "bg-pink-500/10 text-pink-700 border-pink-500/30 dark:bg-pink-500/15 dark:text-pink-300",
  league_admin: "bg-orange-500/10 text-orange-700 border-orange-500/30 dark:bg-orange-500/15 dark:text-orange-300",
  child: "bg-pink-500/10 text-pink-700 border-pink-500/30 dark:bg-pink-500/15 dark:text-pink-300",
  pending: "bg-orange-500/10 text-orange-700 border-orange-500/30 dark:bg-orange-500/15 dark:text-orange-300",
  basic_user: "bg-muted text-muted-foreground border-border",
};

/** Presentation only: role meaning and authorization stay with the saved grant. */
export function roleBadgeClass(role: string) {
  return ROLE_BADGE_CLASSES[role] ?? ROLE_BADGE_CLASSES.basic_user;
}
