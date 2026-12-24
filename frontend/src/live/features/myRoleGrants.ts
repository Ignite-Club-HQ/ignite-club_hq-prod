import { connectLiveClubDomain } from "../domains";
import type { FeatureBackendContext } from "../featureRouter";
import { routingActive } from "../generalActivation";
import { readOwnerTestRouteCached } from '../ownerTestRouting';
import { isScopedContext } from '../scopedContext';
import { memoizedGrants } from '../roleGrantsMemo';
import { readMembershipDiscovery } from '../membershipDiscoveryCache';
import { currentMixedMembershipSession } from '../mixedMembershipRuntime';
import { opencloudEnvironment } from '../opencloudEnvironment';

type Grant = Awaited<ReturnType<Awaited<ReturnType<typeof connectLiveClubDomain>>["actor"]["my_role_grants"]>>[number];

const who = (ctx: FeatureBackendContext) => { try { return ctx.identity.getPrincipal().toText(); } catch { return '?'; } };
async function rawGrants(ctx: FeatureBackendContext): Promise<Grant[]> {
  return memoizedGrants(JSON.stringify(['raw', who(ctx), ctx.target?.host, ctx.target?.networkKind, ctx.target?.canisterIds?.club_domain]), async () => {
    const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
    return actor.my_role_grants();
  });
}

/** Key identifying one grant so the shared and group copies of the same
 * grant (during a move) count once. */
const grantKey = (g: Grant) => `${g.role}|${g.club?.[0] ?? ""}|${g.team?.[0] ?? ""}`;

/** Combine grant lists from the shared canisters and each group, dropping duplicates. */
export function mergeRoleGrants(parts: Grant[][]): Grant[] {
  const seen = new Set<string>(); const out: Grant[] = [];
  for (const g of parts.flat()) { const k = grantKey(g); if (!seen.has(k)) { seen.add(k); out.push(g); } }
  return out;
}

/**
 * The caller's role grants across every club. Roles live with each club, so
 * once group routing is on a moved club's roles sit in its group's
 * club_domain: ask the shared canister and every group the caller belongs to
 * at once and merge. Routing off (shipped): one shared call, as before.
 */
export async function fetchMyRoleGrantsEverywhere(ctx: FeatureBackendContext, options?: { overlapBaseRead?: boolean }): Promise<Grant[]> {
  // Inside one leg of a fan-out: this canister only (no nested fan-out).
  if (isScopedContext(ctx)) return rawGrants(ctx);
  const mixed = currentMixedMembershipSession(ctx);
  if (mixed) {
    const [global, ...parts] = await Promise.all([
      rawGrants(mixed.shared).then(grants => grants.filter(g => !g.club?.[0] && !g.team?.[0])),
      ...mixed.memberClubIds.map(club => mixed.readClub(club, 'club_domain', async context =>
        (await rawGrants(context)).filter(g => g.club?.[0] === club))),
    ]);
    return mergeRoleGrants([global, ...parts]);
  }
  if (options?.overlapBaseRead && opencloudEnvironment() === 'opencloud-dev') {
    // Start the caller's own grants read while routing checks run. The
    // result can only be used by the base route or a verified member-group read.
    void rawGrants(ctx).catch(() => undefined);
  }
  if (!await routingActive(ctx) && !await readOwnerTestRouteCached(ctx)) return rawGrants(ctx);
  const { clubDispatch } = await import("../groupDispatch");
  const target = ctx.target;
  const key = JSON.stringify([who(ctx), target?.alias, target?.host, target?.networkKind,
    Object.entries(target?.canisterIds ?? {}).sort(([a], [b]) => a.localeCompare(b))]);
  return readMembershipDiscovery(key, async (refresh) => {
    // Refresh the verified session only for discovery, never for a page refresh.
    if (refresh && typeof clubDispatch.refreshMembershipSession === 'function') await clubDispatch.refreshMembershipSession();
    // The verified lookup/session already discovered the complete membership
    // inventory. Fetch roles only from those owning groups, not every group
    // plus the shared source and another post-fan-out registry round trip.
    const grants = await clubDispatch.readMemberGroups("membership", "club_domain", rawGrants, mergeRoleGrants);
    // Team grants already name the team's club: record that so team-scoped
    // reads (events, names, chats) go straight to the club's group instead of
    // asking every group which one owns each team.
    const pairs = grants.flatMap((g) => (g.team?.[0] && g.club?.[0] ? [[g.team[0], g.club[0]] as const] : []));
    if (pairs.length && typeof clubDispatch.remember === "function") await clubDispatch.remember("team", pairs).catch(() => undefined);
    return grants;
  });
}
