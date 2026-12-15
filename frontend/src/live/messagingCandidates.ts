import { Principal } from "@icp-sdk/core/principal";
import type { FeatureBackendContext } from "./featureRouter";
import { getLiveMyRoleGrants, listLiveRoleGrants } from "./features/membership";
import { getCachedIcpIdentityProfile } from "./identityProfileCache";
import { readMembershipInScope } from "./membershipRouting";
import { withReadDeadline } from "./readDeadline";

/**
 * Shared candidate-resolution helper for the messaging "pick people" dialogs
 * (AddGroupMembersDialog, CreateGroupDialog, StartDMDialog) when messaging is
 * routed to ICP. Builds the addressable-person list from club_domain role
 * grants (the canister counterpart of the Supabase `user_roles` membership
 * roster) since there is no Supabase `profiles`/`user_roles` table to query
 * for Internet-Identity-only accounts.
 *
 * Display names come from the identity_access profile cache when available
 * (populated after sign-in / profile completion); accounts with no cached
 * profile stay unnamed until the picker unlocks their club-scoped name;
 * principal identifiers must never masquerade as people's names.
 */

export interface LiveMessagingCandidateRole {
  role: string;
  clubId: string | null;
  teamId: string | null;
}

export interface LiveMessagingCandidate {
  /** Principal text — the canonical id for an Internet Identity account. */
  id: string;
  principal: Principal;
  display_name: string;
  avatar_url: string | null;
  roles: LiveMessagingCandidateRole[];
}

/** club_domain account ids are "principal:<text>"; return the bare principal text. */
export function normalizeAccountId(accountId: string): string {
  return accountId.startsWith("principal:") ? accountId.slice("principal:".length) : accountId;
}

export function shortPrincipalLabel(principalText: string): string {
  if (principalText.length <= 12) return principalText;
  return `${principalText.slice(0, 5)}…${principalText.slice(-4)}`;
}

/**
 * Resolves the set of principals holding a role in any of `clubIds`,
 * excluding the caller and anyone in `excludeIds` (e.g. existing group
 * participants). Safe to call with an empty `clubIds` list — returns [].
 */
// Each club roster read is a consensus call with an account check (seconds on
// mainnet). The Messages inbox already reads it when it opens, so remember the
// answer briefly (memory only) and let New Message / group pickers reuse it.
const ROSTER_TTL_MS = 3 * 60_000;
const rosterMemo = new Map<string, { at: number; read: Promise<Awaited<ReturnType<typeof listLiveRoleGrants>>> }>();
function rememberedRoleGrants(ctx: FeatureBackendContext, caller: string, clubId: string) {
  const key = JSON.stringify([caller, ctx.target.host, ctx.target.networkKind,
    Object.entries(ctx.target.canisterIds).sort(([a], [b]) => a.localeCompare(b)), clubId]);
  const hit = rosterMemo.get(key);
  if (hit && Date.now() - hit.at < ROSTER_TTL_MS) return hit.read;
  const read = withReadDeadline(
    readMembershipInScope(ctx, { clubId }, scoped => listLiveRoleGrants(scoped, clubId)),
    "Club members",
    20_000,
  );
  rosterMemo.set(key, { at: Date.now(), read });
  read.catch(() => { if (rosterMemo.get(key)?.read === read) rosterMemo.delete(key); });
  if (rosterMemo.size > 50) rosterMemo.delete(rosterMemo.keys().next().value as string);
  return read;
}
export function __resetMessagingRosterMemo() { rosterMemo.clear(); }

/** Membership IDs for the inbox. Skip picker roles, avatars and device
 * profile lookups while sharing the same account/target-scoped roster read. */
export async function readLiveMessagingRosterIds(ctx: FeatureBackendContext, clubId: string, fresh = false): Promise<Set<string>> {
  const self = ctx.identity.getPrincipal().toText();
  const grants = fresh ? await withReadDeadline(
    readMembershipInScope(ctx, { clubId }, scoped => listLiveRoleGrants(scoped, clubId)), "Club members", 20_000,
  ) : await rememberedRoleGrants(ctx, self, clubId);
  return new Set(grants.map(grant => normalizeAccountId(grant.account_id)).filter(id => id !== self));
}

/** Person selectors unlock through shared clubs; background membership
 * provisioning deliberately retains the roster-only helper below. */
export async function fetchLiveNamedMessagingCandidates(
  ctx: FeatureBackendContext, clubIds: string[], excludeIds: Set<string> = new Set(), signal?: AbortSignal,
): Promise<LiveMessagingCandidate[]> {
  const candidates = await fetchLiveMessagingCandidates(ctx, clubIds, excludeIds);
  const { unlockClubScopedNames } = await import('./clubScopedNames');
  const names = new Map<string, string>();
  await Promise.all([...new Set(clubIds.filter(Boolean))].map(async clubId => {
    const ids = candidates.filter(candidate => candidate.roles.some(role => role.clubId === clubId)).map(candidate => candidate.id);
    const part = await unlockClubScopedNames(ctx, clubId, ids, signal);
    for (const [id, name] of part) if (!names.has(id)) names.set(id, name);
  }));
  if (signal?.aborted) return [];
  return candidates.map(candidate => ({ ...candidate, display_name: names.get(candidate.id) ?? candidate.display_name }));
}

export async function fetchLiveMessagingCandidates(
  ctx: FeatureBackendContext,
  clubIds: string[],
  excludeIds: Set<string> = new Set(),
): Promise<LiveMessagingCandidate[]> {
  const uniqueClubIds = [...new Set(clubIds.filter(Boolean))];
  if (uniqueClubIds.length === 0) return [];

  const selfText = ctx.identity.getPrincipal().toText();
  const grantLists = await Promise.all(
    uniqueClubIds.map((clubId) => rememberedRoleGrants(ctx, selfText, clubId)),
  );

  const byAccount = new Map<string, LiveMessagingCandidateRole[]>();
  for (const grants of grantLists) {
    for (const grant of grants) {
      // club_domain returns account ids as "principal:<text>"; strip the
      // prefix or every grant fails Principal.fromText and the self check —
      // which left default/sub-committee chats with only their creator.
      const accountId = normalizeAccountId(grant.account_id);
      if (accountId === selfText || excludeIds.has(accountId)) continue;
      const roles = byAccount.get(accountId) ?? [];
      roles.push({
        role: grant.role,
        clubId: grant.club[0] ?? null,
        teamId: grant.team[0] ?? null,
      });
      byAccount.set(accountId, roles);
    }
  }

  const candidates: LiveMessagingCandidate[] = [];
  for (const [accountId, roles] of byAccount.entries()) {
    let principal: Principal;
    try {
      principal = Principal.fromText(accountId);
    } catch {
      continue;
    }
    const cachedProfile = getCachedIcpIdentityProfile(accountId);
    candidates.push({
      id: accountId,
      principal,
      display_name: cachedProfile?.displayName && !cachedProfile.displayName.startsWith('pii-display-name:')
        ? cachedProfile.displayName : 'Name unavailable',
      avatar_url: cachedProfile?.avatarRef ?? null,
      roles,
    });
  }
  return candidates;
}

/**
 * Load contacts for the global New Message picker as well as a club-scoped one.
 * With no selected club, discover the caller's memberships first instead of
 * treating "all clubs" as an empty roster. Each roster is still read from its
 * owning group by fetchLiveMessagingCandidates.
 */
export async function fetchLiveMessagingCandidatesForMember(
  ctx: FeatureBackendContext,
  activeClubId?: string | null,
): Promise<LiveMessagingCandidate[]> {
  const clubIds = activeClubId
    ? [activeClubId]
    : [...new Set((await getLiveMyRoleGrants(ctx))
      .map(grant => grant.club[0])
      .filter((clubId): clubId is string => !!clubId))];
  return fetchLiveMessagingCandidates(ctx, clubIds);
}

/**
 * First club the caller shares with `otherId`, read from club_domain (the
 * membership authority) with each roster read in its owning group's scope.
 * The messaging canister's own membership mirror can lag behind club_domain
 * (members added by an admin never reach it), so DM eligibility and the DM
 * name locator use this instead. Returns null when no shared club is found.
 */
export async function findLiveSharedClubId(
  ctx: FeatureBackendContext,
  otherId: string,
): Promise<string | null> {
  const theirId = normalizeAccountId(otherId);
  const clubIds = [...new Set((await getLiveMyRoleGrants(ctx))
    .map(grant => grant.club[0])
    .filter((clubId): clubId is string => !!clubId))];
  const selfText = ctx.identity.getPrincipal().toText();
  const results = await Promise.all(clubIds.map(async clubId => {
    try {
      const grants = await rememberedRoleGrants(ctx, selfText, clubId);
      return grants.some(g => normalizeAccountId(g.account_id) === theirId) ? clubId : null;
    } catch {
      return null;
    }
  }));
  return results.find(Boolean) ?? null;
}
