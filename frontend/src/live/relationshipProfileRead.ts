import { Principal } from '@icp-sdk/core/principal';
import { withFeatureBackend, type FeatureBackendContext } from './featureRouter';
import { privateProfileSearchRehearsalEnabled } from './privateProfileSearchMode';
import { readPrivateProfileEvidence } from './privateProfileEvidence';
import { createLivePrivateProfileAuthorityResolver } from './privateProfileAuthority';
import { listLiveProfilesByIds } from './features/identityAccessClient';
import { capturePrivateProfileSession } from './privateProfileSession';
import { privateClubNameDisplaysEnabled } from './privateClubNameDisplayMode';
import { createDevCrossGroupTeamNameResolver, devG2SharedClubNamesEnabled, clubNameDisplaysActive } from './devCrossGroupTeamNameRoute';
import { readLinkedClubProfileNames } from './linkedClubProfileNames';

export type ProfileRelationship = {
  kind: 'club' | 'team' | 'family' | 'competition' | 'league' | 'direct' | 'broadcast' | 'competition_admin';
  resource: string;
};

/** The selector describes the request, never grants access. The original PII
 * verifier checks all people against the exact owning service and resource.
 * Scoped private labels never enter the audience-agnostic profile cache. */
export async function readRelationshipProfiles(
  owner: FeatureBackendContext, ids: readonly string[], relationship: ProfileRelationship,
  signal?: AbortSignal,
  options: { partialNames?: boolean; onStep?: (step: import('@/lib/nameUnlockProgress').NameUnlockStep) => void; resolveLinkedSenders?: boolean } = {},
) {
  relationship = { ...relationship };
  ids = [...ids];
  if (!relationship.resource.trim()) throw new Error('An exact profile relationship is required.');
  const domain = relationship.kind === 'competition' ? 'competition_domain'
    : relationship.kind === 'league' ? 'mini_league_domain' : ['direct', 'broadcast', 'competition_admin'].includes(relationship.kind) ? 'messaging_domain' : 'club_domain';
  const authorityId = owner.target.canisterIds[domain];
  const identity = owner.identity;
  const principal = identity.getPrincipal().toText();
  const target = JSON.stringify(owner.target);
  const sessionActive = capturePrivateProfileSession();
  const active = () => {
    sessionActive();
    if (signal?.aborted || owner.identity !== identity || identity.getPrincipal().toText() !== principal
      || JSON.stringify(owner.target) !== target) throw new Error('Profile relationship changed or cancelled.');
  };
  active();
  return withFeatureBackend('membership', {
    supabase: async () => { throw new Error('Private relationship profiles require Internet Identity.'); },
    icp: async shared => {
      active();
      if (shared.identity !== identity) throw new Error('Profile reader identity changed.');
      const rehearsal = privateProfileSearchRehearsalEnabled();
      const enforcedClubNames = clubNameDisplaysActive(owner.target);
      // Never unlock a team's adults with personal/team-scoped keys after
      // club-key enforcement. Callers must pass the independently resolved
      // owning club ID, not infer it from the team or a profile reference.
      if (enforcedClubNames && relationship.kind === 'team') {
        throw new Error('Team member names require the owning club audience.');
      }
      const devSharedClub = relationship.kind === 'club' && devG2SharedClubNamesEnabled(owner.target, relationship.resource);
      const releasedClub = relationship.kind === 'club' &&
        (privateClubNameDisplaysEnabled() || enforcedClubNames || devSharedClub);
      // DEV only: source resolution can serve either the historical exact-team
      // path, or an explicitly operator-released shared CLUB key. The browser
      // does not grant access; original PII, Identity and owning G2 Club must
      // independently authorise every name against the selected audience.
      const devTeamResolver = (relationship.kind === 'team' || devSharedClub)
        ? createDevCrossGroupTeamNameResolver(owner) : undefined;
      // The original G1 -> registered G2 DEV route is independently pinned and
      // its Identity/PII/Club audience release is server-gated. Lovable mobile
      // builds need not inherit the separately provisioned ICP asset-canister
      // display flag to request this exact team authorization. A missing or
      // foreign DEV route still fails closed; this grants no private name.
      const releasedTeam = Boolean(devTeamResolver) && relationship.kind === 'team';
      const { fillUnnamedRowsAsAppAdmin } = await import('./adminNameFallback');
      if (!rehearsal && !releasedClub && !releasedTeam) {
        const rows = await fillUnnamedRowsAsAppAdmin(shared, await listLiveProfilesByIds(shared, ids), signal);
        active();
        return rows;
      }
      if (!authorityId) throw new Error('Profile relationship authority is missing.');
      const authority = Principal.fromText(authorityId);
      if (authority.isAnonymous() || authority.toText() === 'aaaaa-aa') throw new Error('Invalid profile relationship authority.');
      // Build the resolver lazily: readable legacy profiles retain zero extra
      // network work; encrypted references require independently supplied evidence.
      let resolver: ReturnType<typeof createLivePrivateProfileAuthorityResolver> | undefined;
      const privateOptions = {
        signal,
        audience: { ...relationship, authority, profile_revision: 0n },
        // One refused or unfinished member must not blank everyone else's
        // name; each unnamed person carries a diagnostic instead.
        ...(options.partialNames !== false ? { partialNames: true } : {}),
        ...(options.onStep ? { onStep: options.onStep } : {}),
        ...(devTeamResolver && !rehearsal
          ? { resolveAuthority: devTeamResolver }
          : rehearsal ? { resolveAuthority: async (original: string) => {
          active();
          if (!resolver) {
            const evidence = await readPrivateProfileEvidence(shared);
            active();
            if (!evidence) throw new Error('Verified private-profile deployment evidence is required.');
            resolver = createLivePrivateProfileAuthorityResolver(shared, evidence);
          }
          const lease = await resolver(original);
          active();
          return { context: lease.context, confirm: async () => { active(); await lease.confirm(); active(); } };
        } } : {}),
      };
      const rows = await listLiveProfilesByIds(shared, ids, privateOptions);
      active();
      const known = new Set(rows.map(row => row.account_id));
      const linked = options.resolveLinkedSenders && relationship.kind === 'club'
        ? await readLinkedClubProfileNames(shared, ids.filter(id => !known.has(id)), privateOptions, active)
        : [];
      active();
      // People whose club copy doesn't exist yet stay unnamed for members;
      // app admins (server-checked) read them through the admin name store.
      const named = await fillUnnamedRowsAsAppAdmin(shared, rows, signal);
      active();
      return [...named, ...linked];
    },
  }, { shared: 'person' });
}

/** Legacy Supabase cache stays unchanged; ICP resolves exact ownership first. */
export async function selectRelationshipProfiles(ids: readonly string[], relationship: ProfileRelationship) {
  if (['direct', 'broadcast', 'competition_admin'].includes(relationship.kind)) throw new Error('Message profiles require an explicit authorized conversation context.');
  if (relationship.kind === 'family') throw new Error('Family profiles require an explicit owning child context.');
  const scope = relationship.kind === 'league' ? { miniLeagueId: relationship.resource }
    : relationship.kind === 'competition' ? { competitionId: relationship.resource }
    : relationship.kind === 'team' ? { teamId: relationship.resource }
    : { clubId: relationship.resource };
  const feature = relationship.kind === 'league' ? 'mini_leagues'
    : relationship.kind === 'competition' ? 'competitions' : 'membership';
  return withFeatureBackend(feature, {
    supabase: async () => (await import('@/lib/profileCache')).selectCachedProfilesByIds(ids),
    icp: async owner => {
      const rows = await readRelationshipProfiles(owner, ids, relationship);
      return { data: rows.map(row => ({ id: row.account_id, display_name: row.display_name, avatar_url: row.avatar_ref[0] ?? null })), error: null };
    },
  }, scope);
}
