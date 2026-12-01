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
  const [{ listLiveRoleGrants }, { readRelationshipProfiles }] = await Promise.all([
    import('@/live/features/membership'), import('@/live/relationshipProfileRead'),
  ]);
  const grants = await listLiveRoleGrants(ctx, clubId);
  active();
  const ids = [...new Set(grants.map(grant => grant.account_id))].sort();
  if (ids.length > 2500) throw new Error('Club member search is too large.');
  const matches: Array<{ id: string; account_id: string; display_name: string; avatar_url: string | null; masked_email: null }> = [];
  let namesUnavailable = false;
  // Bound name work; do not store decrypted search names on disk.
  for (let start = 0; start < ids.length; start += 25) {
    const requested = ids.slice(start, start + 25);
    const profiles = await readRelationshipProfiles(ctx, requested, { kind: 'club', resource: clubId }, signal);
    active();
    if (profiles.some(profile => !requested.includes(profile.account_id))) throw new Error('Member search returned an unexpected person.');
    if (requested.some(id => !profiles.some(profile => profile.account_id === id))) namesUnavailable = true;
    for (const profile of profiles) {
      const name = profile.display_name;
      if (!name || name.startsWith('pii-')) namesUnavailable = true;
      if (name && !name.startsWith('pii-') && name.toLocaleLowerCase().includes(needle)) {
        matches.push({ id: profile.principal.toText(), account_id: profile.account_id, display_name: name, avatar_url: null, masked_email: null });
      }
    }
  }
  const confirmed = await listLiveRoleGrants(ctx, clubId);
  active();
  if (JSON.stringify([...new Set(confirmed.map(grant => grant.account_id))].sort()) !== JSON.stringify(ids)) {
    throw new Error('Club membership changed during search.');
  }
  if (!matches.length && namesUnavailable) throw new Error('Saved member names could not be loaded.');
  return [...new Map(matches.map(row => [row.id, row])).values()].slice(0, limit);
}