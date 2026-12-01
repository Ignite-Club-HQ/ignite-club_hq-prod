import type { FeatureBackendContext } from '@/live/featureRouter';

export function hasClubAssignment(
  grants: readonly { account_id: string; role: string; team: readonly string[] }[],
  ids: readonly string[],
  role: string,
) {
  const normalize = (id: string) => id.replace(/^principal:/, '');
  const wanted = new Set(ids.map(normalize));
  return grants.some(grant => grant.team.length === 0 && grant.role === role && wanted.has(normalize(grant.account_id)));
}

/** Reuse the roster's released, exact-club name reader, not plaintext directory search. */
export async function searchClubMembersByName(
  ctx: FeatureBackendContext, clubId: string, query: string, signal?: AbortSignal, limit = 8,
) {
  if (!clubId.trim() || !Number.isInteger(limit) || limit < 1 || limit > 25 || query.trim().length > 80) throw new Error('Invalid club member search.');
  const needle = query.trim().toLocaleLowerCase();
  if (needle.length < 2) return [];
  const identity = ctx.identity;
  const principal = identity.getPrincipal().toText();
  const target = JSON.stringify(ctx.target);
  const active = () => {
    if (signal?.aborted || ctx.identity !== identity || identity.getPrincipal().toText() !== principal || JSON.stringify(ctx.target) !== target) {
      throw new Error('Member search changed or cancelled.');
    }
  };
  active();
  const [{ listLiveRoleGrants }, { listLiveProfilesByIds }] = await Promise.all([
    import('@/live/features/membership'), import('@/live/features/identityAccessClient'),
  ]);
  const grants = await listLiveRoleGrants(ctx, clubId);
  active();
  const ids = [...new Set(grants.filter(grant => !grant.club?.length || grant.club[0] === clubId).map(grant => grant.account_id))];
  if (ids.length > 2500) throw new Error('Club member search is too large.');
  // Same club-scoped name reader as the member list, so every listed name is searchable.
  const profiles = await listLiveProfilesByIds(ctx, ids, { clubId, signal });
  active();
  const allowed = new Set(ids);
  const matches = profiles
    .filter(profile => allowed.has(profile.account_id))
    .flatMap(profile => {
      const name = profile.display_name;
      if (!name || name.startsWith('pii-') || !name.toLocaleLowerCase().includes(needle)) return [];
      const principal = (profile as { principal?: { toText(): string } }).principal?.toText();
      const id = profile.account_id.replace(/^principal:/, '') || principal || profile.account_id;
      return [{ id, account_id: profile.account_id, display_name: name, avatar_url: null as string | null, masked_email: null }];
    });
  return [...new Map(matches.map(row => [row.id, row])).values()].slice(0, limit);
}
