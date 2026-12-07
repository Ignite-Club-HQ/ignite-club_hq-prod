/** Paid Bronze fixture for replica scenarios that require multiple teams in one club. */
export function bronzeClubSubscription(clubId) {
  return {
    club_id: clubId, plan: 'usd_v2_small', is_pro: true, is_pro_football: false,
    admin_pro_override: false, admin_pro_football_override: false, is_trial: false,
    expires_at_ms: [], team_limit: [], trial_ends_at_ms: [], cancelled_at_ms: [], activated_at_ms: [],
  };
}
