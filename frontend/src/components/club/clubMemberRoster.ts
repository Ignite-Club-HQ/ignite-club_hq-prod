import { queryOptions } from '@tanstack/react-query';

/** Both collapsed totals and expanded rows consume the same authorized grants. */
export function clubMemberRosterQuery(clubId: string, userId: string | undefined) {
  return queryOptions({
    queryKey: ['icp-club-member-roster', clubId, userId],
    staleTime: 30_000,
    queryFn: async () => {
      const [{ icpCtx }, { readMembershipInScope }, { connectLiveClubDomain }, { unwrapCandid }] = await Promise.all([
        import('@/lib/icpClubTeamLookup'), import('@/live/membershipRouting'),
        import('@/live/domains'), import('@/live/features/candid'),
      ]);
      const ctx = await icpCtx();
      return readMembershipInScope(ctx, { clubId }, async scoped => {
        const { actor } = await connectLiveClubDomain(scoped.target, scoped.identity);
        return (await unwrapCandid(actor.read_account_list_role_grants(clubId), 'Read club member roles'))
          .filter(grant => grant.club[0] === clubId);
      });
    },
  });
}

export function countClubMemberRoster(grants: readonly { account_id: string }[]) {
  const adults = new Set(grants.map(grant => grant.account_id.replace(/^principal:/, '')).filter(Boolean)).size;
  return { adults, total: adults, juniors: 0, growth: 0, monthChange: 0 };
}