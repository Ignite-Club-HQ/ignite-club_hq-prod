import { queryOptions } from '@tanstack/react-query';
import { capturePrivateProfileSession } from '@/live/privateProfileSession';

/** Both collapsed totals and expanded rows consume the same authorized grants. */
export function clubMemberRosterQuery(clubId: string, userId: string | undefined) {
  return queryOptions({
    queryKey: ['club-members-roles', clubId, userId, 'icp-roster'],
    meta: { persist: false },
    staleTime: 30_000,
    queryFn: async () => {
      const active = capturePrivateProfileSession();
      const [{ icpCtx }, { readMembershipInScope }, { connectLiveClubDomain }, { unwrapCandid }] = await Promise.all([
        import('@/lib/icpClubTeamLookup'), import('@/live/membershipRouting'),
        import('@/live/domains'), import('@/live/features/candid'),
      ]);
      const ctx = await icpCtx();
      if (!userId || ctx.identity.getPrincipal().toText() !== userId) throw new Error('Club roster session changed');
      active();
      const grants = await readMembershipInScope(ctx, { clubId }, async scoped => {
        const { actor } = await connectLiveClubDomain(scoped.target, scoped.identity);
        return unwrapCandid(actor.read_account_list_role_grants(clubId), 'Read club member roles');
      });
      active();
      return grants.flatMap(grant => {
        const account_id = rosterAccountId(grant.account_id);
        return grant.club[0] === clubId && account_id ? [{ ...grant, account_id }] : [];
      });
    },
  });
}

function rosterAccountId(id: string) {
  return id.replace(/^principal:/, '');
}

export function countClubMemberRoster(grants: readonly { account_id: string }[]) {
  const adults = new Set(grants.map(grant => rosterAccountId(grant.account_id)).filter(Boolean)).size;
  return { adults, total: adults, juniors: 0, growth: 0, monthChange: 0 };
}