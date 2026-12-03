/**
 * Single source of truth for "which children may RSVP to this event".
 *
 * Events are scoped three ways:
 *  (a) team_id set                          → single team
 *  (b) team_id NULL + target_team_ids       → club-wide event targeting teams
 *  (c) team_id NULL + no target_team_ids    → truly club-wide
 *
 * The order of checks is non-negotiable: adults-only / audience / role
 * restrictions are evaluated BEFORE any team lookup, and no step ever widens
 * the result — an empty set stays empty.
 */
import { supabase } from "@/integrations/supabase/client";
import { resolveRsvpAudience, shouldPromptPlayer } from "@/lib/rsvpAudience";
import { getEventEligibleTeamIds } from "@/lib/eventAudience";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";
import { withFeatureBackend } from "@/live/featureRouter";
import { listMyLiveOwnChildren, listLiveTeams } from "@/live/features/club";
import { resolveLivePiiTextBatch } from "@/live/features/vault";

export type RsvpChild = { id: string; name: string; parent_id?: string | null };

export type RsvpChildScopeEvent = {
  id?: string;
  team_id: string | null;
  club_id: string | null;
  target_team_ids?: string[] | null;
  rsvp_audience?: string | null;
  adults_only?: boolean | null;
  restricted_to_roles?: string[] | null;
};

/**
 * True when children must never be shown for this event (adults-only,
 * parents-only audience, or a role-restricted event).
 */
export function childrenAreExcluded(
  event: RsvpChildScopeEvent | null | undefined,
  teamDefaultAudience?: string | null,
): boolean {
  if (!event) return true;
  if (event.adults_only === true) return true;
  const audience = resolveRsvpAudience(event.rsvp_audience ?? null, teamDefaultAudience ?? null);
  if (!shouldPromptPlayer(audience)) return true;
  if (Array.isArray(event.restricted_to_roles) && event.restricted_to_roles.length > 0) return true;
  return false;
}

/** Team ids belonging to a club (used to bound unscoped club-wide events). */
async function teamIdsForClub(clubId: string): Promise<string[]> {
  const { data } = await supabase.from("teams").select("id").eq("club_id", clubId);
  return (data ?? []).map((t: any) => t.id);
}

/** Keep only children with a child_team_assignments row in one of `teamIds`. */
async function intersectWithTeams(children: RsvpChild[], teamIds: string[]): Promise<RsvpChild[]> {
  if (children.length === 0 || teamIds.length === 0) return [];
  const { data, error } = await supabase
    .from("child_team_assignments")
    .select("child_id")
    .in("team_id", teamIds)
    .in("child_id", children.map((c) => c.id));
  if (error) return [];
  const inScope = new Set((data ?? []).map((a: any) => a.child_id));
  return children.filter((c) => inScope.has(c.id));
}


/** Authoritative club-owned child/team eligibility, fail-closed. */
type IcpChildCandidate = RsvpChild & { teamIds: string[] };

async function intersectWithTeamsIcp(
  children: IcpChildCandidate[],
  scope: { teamIds?: string[]; clubId?: string | null },
): Promise<RsvpChild[]> {
  if (!children.length || !scope.clubId) return [];
  const clubId = scope.clubId;
  try {
    // Teams live in the event's own club group: route by club, not by the
    // caller's default group, so a club placed in another group still
    // confirms its teams.
    const teams = await withFeatureBackend("membership", {
      supabase: async () => [] as Awaited<ReturnType<typeof listLiveTeams>>,
      icp: (ctx) => listLiveTeams(ctx, clubId),
    }, { clubId });
    const liveIds = new Set(teams.filter(t => t.is_active && !t.archived && t.deleted_at_ms.length === 0).map(t => t.id));
    const eligible = scope.teamIds?.length
      ? scope.teamIds.filter(id => liveIds.has(id))
      : [...liveIds];
    if (!eligible.length) return [];
    return children
      .filter(c => c.teamIds.some(id => eligible.includes(id)))
      .map(({ teamIds: _teamIds, ...child }) => child);
  } catch {
    return [];
  }
}

function mergeCandidates(parts: unknown[]): IcpChildCandidate[] {
  const byId = new Map<string, IcpChildCandidate>();
  for (const part of parts) {
    for (const child of (Array.isArray(part) ? part : []) as IcpChildCandidate[]) {
      const prev = byId.get(child.id);
      if (!prev) { byId.set(child.id, { ...child, teamIds: [...child.teamIds] }); continue; }
      prev.teamIds = [...new Set([...prev.teamIds, ...child.teamIds])];
      if (prev.name === "Child" && child.name !== "Child") prev.name = child.name;
    }
  }
  return [...byId.values()];
}

/**
 * The caller's children from every club group they belong to (the same
 * inventory My Children shows). A child is stored in the group where it was
 * created, which need not be the group serving this event's club.
 */
async function getIcpCandidateChildren(): Promise<IcpChildCandidate[]> {
  const merged = await withFeatureBackend<IcpChildCandidate[]>("membership", {
    supabase: async () => [],
    icp: async (ctx) => {
      const children = await listMyLiveOwnChildren(ctx);
      if (!children.length) return [];
      const names = await resolveLivePiiTextBatch(
        ctx, children.map(c => c.id), "name", "rsvp_scope", "RSVP child names",
      ).catch(() => new Map<string, string>());
      return children.map(c => ({
        id: c.id,
        name: names.get(c.id) ?? "Child",
        parent_id: c.parent.length ? c.parent[0].toText() : null,
        teamIds: c.teams,
      }));
    },
  }, { everyGroup: true, merge: mergeCandidates });
  return mergeCandidates([merged]);
}

/** Every child the caller looks after, from all of their club groups. */
export async function listMyIcpChildrenAcrossGroups(): Promise<RsvpChild[]> {
  return (await getIcpCandidateChildren()).map(({ teamIds: _teamIds, ...child }) => child);
}

async function resolveIcpChildrenInScope(event: RsvpChildScopeEvent): Promise<RsvpChild[]> {
  if (!event.club_id) return [];
  const candidates = await getIcpCandidateChildren();
  if (candidates.length === 0) return [];
  const eligible = getEventEligibleTeamIds(event);
  return intersectWithTeamsIcp(candidates, eligible ? { teamIds: eligible, clubId: event.club_id } : { clubId: event.club_id });
}

/**
 * The current user's children that are in scope for this event.
 */
export async function resolveRsvpChildren({
  event,
  userId,
  teamDefaultAudience,
}: {
  event: RsvpChildScopeEvent | null | undefined;
  userId: string | null | undefined;
  teamDefaultAudience?: string | null;
}): Promise<RsvpChild[]> {
  if (!event || !userId) return [];

  // Step 1 — adults/parents-only + role restrictions, before any team lookup.
  if (childrenAreExcluded(event, teamDefaultAudience)) return [];

  if (isFeatureRoutedToIcp("events")) return resolveIcpChildrenInScope(event);

  // Step 2 — candidate children (own + guardian-linked), deduped.
  const [ownRes, guardianRes] = await Promise.all([
    supabase.from("children").select("id, name, parent_id").eq("parent_id", userId),
    supabase
      .from("child_guardians")
      .select("child_id, children!inner (id, name, parent_id)")
      .eq("guardian_id", userId),
  ]);
  const candidates: RsvpChild[] = [];
  const seen = new Set<string>();
  for (const c of [
    ...((ownRes.data ?? []) as any[]),
    ...((guardianRes.data ?? []) as any[]).map((g) => g.children).filter(Boolean),
  ]) {
    if (!c?.id || seen.has(c.id)) continue;
    seen.add(c.id);
    candidates.push({ id: c.id, name: c.name, parent_id: c.parent_id ?? null });
  }
  if (candidates.length === 0) return [];

  // Step 3 — team scoping. Never widen.
  const eligible = getEventEligibleTeamIds(event);
  if (eligible) return intersectWithTeams(candidates, eligible);

  if (!event.club_id) return [];
  const clubTeamIds = await teamIdsForClub(event.club_id);
  return intersectWithTeams(candidates, clubTeamIds);
}

/**
 * Full child roster for the event (admin "not responded" list, player-of-match).
 * Same scoping and same adults-only/parents-only short-circuit.
 */
export async function resolveEventChildRoster({
  event,
  teamDefaultAudience,
}: {
  event: RsvpChildScopeEvent | null | undefined;
  teamDefaultAudience?: string | null;
}): Promise<RsvpChild[]> {
  if (!event) return [];
  if (childrenAreExcluded(event, teamDefaultAudience)) return [];

  if (isFeatureRoutedToIcp("events")) return resolveIcpChildrenInScope(event);

  const eligible = getEventEligibleTeamIds(event);
  let teamIds: string[] = eligible ?? [];
  if (!eligible && event.club_id) teamIds = await teamIdsForClub(event.club_id);
  if (teamIds.length === 0) return [];

  const { data, error } = await supabase
    .from("child_team_assignments")
    .select("child_id, children (id, name, parent_id)")
    .in("team_id", teamIds);
  if (error) return [];

  const out: RsvpChild[] = [];
  const seen = new Set<string>();
  for (const row of data ?? []) {
    const c: any = (row as any).children;
    if (!c?.id || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push({ id: c.id, name: c.name, parent_id: c.parent_id ?? null });
  }
  return out;
}
