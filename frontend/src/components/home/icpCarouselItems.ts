import type { FeatureBackendContext } from "@/live/featureRouter";
import { getLiveMyRoleGrants } from "@/live/features/membership";
import { getLiveTeam, getLiveClubProfile, getLiveTeamSubscription, listLiveTeams } from "@/live/features/club";
import { listMyLiveMiniLeagues, listLiveMiniLeaguesByClub, getLiveMiniLeague } from "@/live/features/miniLeagues";

export interface TeamOrLeague {
  id: string;
  name: string;
  logo_url: string | null;
  club_logo_url: string | null;
  type: "team" | "league" | "competition";
  club_name: string;
  sport: string | null;
  club_id: string;
  canManage: boolean;
  isOnTrial?: boolean;
  /** For competition cards: comma-separated list of the user's teams entered */
  competitionTeamsLabel?: string;
  competitionTeamCount?: number;
}


const pendingInventories = new Map<string, Promise<TeamOrLeague[]>>();

export function fetchIcpCarouselItems(
  ctx: FeatureBackendContext,
  activeClubFilter: string | null,
  options: { includeTrial?: boolean; inventory?: "teams" | "leagues" } = {},
): Promise<TeamOrLeague[]> {
  // Time-boxing an observer cannot cancel an already submitted canister read.
  // Rejoining it prevents resume/retry from multiplying physical requests.
  const principal = ctx.identity?.getPrincipal().toText();
  if (!principal) return loadIcpCarouselItems(ctx, activeClubFilter, options);
  const key = JSON.stringify([principal, ctx.target, activeClubFilter, options]);
  const pending = pendingInventories.get(key);
  if (pending) return pending;
  const read = loadIcpCarouselItems(ctx, activeClubFilter, options);
  pendingInventories.set(key, read);
  void read.finally(() => { if (pendingInventories.get(key) === read) pendingInventories.delete(key); }).catch(() => undefined);
  return read;
}

async function loadIcpCarouselItems(
  ctx: FeatureBackendContext,
  activeClubFilter: string | null,
  options: { includeTrial?: boolean; inventory?: "teams" | "leagues" } = {},
): Promise<TeamOrLeague[]> {
  // Player leagues are caller-authorized independently of team role grants.
  // Start both inventories together, retaining errors until consumed so an
  // early league rejection cannot become unhandled while roles are pending.
  const mineRead = (options.inventory === "teams" ? Promise.resolve([]) : listMyLiveMiniLeagues(ctx)).then(
    value => ({ ok: true as const, value }),
    error => ({ ok: false as const, error }),
  );
  const grants = (await getLiveMyRoleGrants(ctx)) as unknown as {
    club: [] | [string];
    team: [] | [string];
    role: string;
  }[];
  const teamIds = [...new Set(grants.flatMap((g) => g.team))];
  const leagueAdminClubIds = [...new Set(
    grants.flatMap((g) => g.role === "league_admin" ? g.club : []),
  )];
  // Club admins see every team in their club, same as the Messages list.
  // Teams created through the ChatGPT connector (save_team) grant nobody a
  // team role, so without this the club's own admin got an empty carousel.
  const adminClubIds = [...new Set(
    grants.flatMap((g) => (!g.team.length && g.club[0] && ["club_admin", "app_admin"].includes(g.role)) ? [g.club[0]] : []),
  )];
  // Team rows already fetched via the admin club listing, keyed by team id,
  // so those teams skip the per-team read below.
  const adminClubTeams = new Map<string, { id: string; club_id: string; name: string; logo_url?: [] | [string]; archived?: boolean; deleted_at_ms?: [] | [unknown] }>();
  if (options.inventory !== "leagues" && adminClubIds.length > 0) {
    const rows = await Promise.all(adminClubIds.map((clubId) => listLiveTeams(ctx, clubId)));
    for (const team of rows.flat()) {
      if (team.archived || team.deleted_at_ms?.length) continue;
      if (activeClubFilter && team.club_id !== activeClubFilter) continue;
      adminClubTeams.set(team.id, team);
    }
  }
  const allTeamIds = [...new Set([...teamIds, ...adminClubTeams.keys()])];

  type ClubMeta = { name: string; logo_url: string | null; sport: string | null };
  const clubMeta = new Map<string, Promise<ClubMeta>>();
  const getClubMeta = (clubId: string): Promise<ClubMeta> => {
    const existing = clubMeta.get(clubId);
    if (existing) return existing;
    const pending = getLiveClubProfile(ctx, clubId).then(([p]) => ({
      name: p?.name ?? "", logo_url: p?.logo_url[0] ?? null, sport: p?.sport[0] ?? null,
    }));
    clubMeta.set(clubId, pending);
    return pending;
  };

  const result: TeamOrLeague[] = [];

  const teams = Promise.all(
    (options.inventory === "leagues" ? [] : allTeamIds).map(async (teamId) => {
      try {
        // The trial flag only depends on the team id, so read it alongside the
        // team row (both coalesce into one get_teams / get_team_subscriptions
        // call). The result is discarded unless the team itself is visible.
        const subRead = options.includeTrial === false
          ? Promise.resolve(null)
          : getLiveTeamSubscription(ctx, teamId).catch(() => null);
        // Team grants usually carry their club id: warm that club's profile in
        // the same round trip. It is only used if the team row confirms it.
        for (const g of grants) if (g.team[0] === teamId && g.club[0]) void getClubMeta(g.club[0]);
        const raw = adminClubTeams.get(teamId) ?? ((await getLiveTeam(ctx, teamId)) as any);
        const team = Array.isArray(raw) ? raw[0] : raw;
        if (!team || team.archived || team.deleted_at_ms?.length) return;
        if (activeClubFilter && team.club_id !== activeClubFilter) return;
        const teamRoles = grants.filter((g) => g.team[0] === teamId);
        const clubRoles = grants.filter((g) => g.club[0] === team.club_id);
        const canManage =
          teamRoles.some((g) => ["coach", "team_admin"].includes(g.role)) ||
          clubRoles.some((g) => ["club_admin", "app_admin"].includes(g.role));
        const [meta, sub] = await Promise.all([
          getClubMeta(team.club_id),
          subRead,
        ]);
        const isOnTrial = !!(sub?.is_pro && sub?.trial_ends_at_ms);
        result.push({
          id: team.id,
          name: team.name,
          logo_url: team.logo_url?.[0] ?? null,
          club_logo_url: meta.logo_url,
          type: "team",
          club_name: meta.name,
          sport: meta.sport,
          club_id: team.club_id,
          canManage,
          isOnTrial,
        });
      } catch (error) {
        // Absence is the successful null row above. A failed resumed request
        // must not certify an empty inventory or discard existing cards.
        throw error;
      }
    }),
  );

  const leagues = (async () => {
  if (options.inventory === "teams") return;
  const leagueRows = new Map<string, { id: string; name?: string; club_id?: string }>();
  const [mine, byClub] = await Promise.all([
    mineRead.then(result => {
      if (result.ok === false) throw result.error;
      return result.value;
    }),
    Promise.all(leagueAdminClubIds.map(id => listLiveMiniLeaguesByClub(ctx, id))),
  ]);
  for (const league of [...mine, ...byClub.flat()]) leagueRows.set(league.id, league);
  await Promise.all(
    [...leagueRows].map(async ([leagueId, discovered]) => {
      try {
        // Both inventory methods already return caller-authorized full rows.
        // Keep the detail fallback only for older incomplete inventory DTOs.
        const raw = discovered.name !== undefined && discovered.club_id !== undefined
          ? discovered
          : (await getLiveMiniLeague(ctx, leagueId)) as any;
        const league = Array.isArray(raw) ? raw[0] : raw;
        if (!league || league.status === "deleted" || league.status === "archived") return;
        if (activeClubFilter && league.club_id !== activeClubFilter) return;
        const meta = await getClubMeta(league.club_id);
        result.push({
          id: league.id,
          name: league.name,
          logo_url: league.logo_url?.[0] ?? null,
          club_logo_url: meta.logo_url,
          type: "league",
          club_name: meta.name,
          sport: meta.sport,
          club_id: league.club_id,
          canManage: leagueAdminClubIds.includes(league.club_id),
        });
      } catch (error) { throw error; }
    }),
  );

  })();
  // Failed inventories still reject; never certify an empty carousel.
  await Promise.all([teams, leagues]);

  return result.sort((a, b) => {
    if (a.canManage && !b.canManage) return -1;
    if (!a.canManage && b.canManage) return 1;
    if (a.type === "team" && b.type === "league") return -1;
    if (a.type === "league" && b.type === "team") return 1;
    return a.name.localeCompare(b.name);
  });
}

