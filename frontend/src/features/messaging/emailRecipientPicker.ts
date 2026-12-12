import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { isClubSubscriptionActive } from "@/lib/proEntitlement";

type Client = Pick<SupabaseClient<Database>, "from">;
type Tables = Database["public"]["Tables"];
type Role = Pick<Tables["user_roles"]["Row"], "user_id" | "role" | "club_id" | "team_id">;
type Team = Pick<Tables["teams"]["Row"], "id" | "name" | "club_id">;
type Rows<T> = { data: T[] | null; error: unknown };
const roleFields = "user_id, role, club_id, team_id";
const defaultDmRoles = ["app_admin", "club_admin", "team_admin"];
const pageSize = 500;
const idBatchSize = 75;

async function rows<T>(request: PromiseLike<Rows<T>>): Promise<T[]> {
  const result = await request;
  if (result.error) throw result.error;
  return result.data ?? [];
}

async function readIdBatches<T>(ids: readonly string[], read: (batch: string[]) => Promise<T[]>): Promise<T[]> {
  const result: T[] = [];
  for (let start = 0; start < ids.length; start += idBatchSize) {
    result.push(...await read(ids.slice(start, start + idBatchSize)));
  }
  return result;
}

async function readPages<T>(read: (start: number, end: number) => Promise<T[]>): Promise<T[]> {
  const result: T[] = [];
  for (let start = 0; ; start += pageSize) {
    const page = await read(start, start + pageSize - 1);
    result.push(...page);
    if (page.length < pageSize) return result;
  }
}

function roleClub(role: Role, teams: ReadonlyMap<string, Team>): string | null {
  return (role.team_id && teams.get(role.team_id)?.club_id) || role.club_id;
}

export async function readEmailPickerAccess(client: Client, userId: string, selectedClub: string | null, signal: AbortSignal) {
  const ownRoles = await readPages((start, end) => rows(client.from("user_roles").select(roleFields)
    .eq("user_id", userId).order("id").range(start, end).abortSignal(signal)));
  const teamIds = [...new Set(ownRoles.flatMap(role => role.team_id ? [role.team_id] : []))];
  const teams = await readIdBatches(teamIds, ids => rows(client.from("teams").select("id, name, club_id")
    .in("id", ids).abortSignal(signal)));
  const teamById = new Map(teams.map(team => [team.id, team]));
  const clubRoles = new Map<string, Set<string>>();
  for (const role of ownRoles) {
    const club = roleClub(role, teamById);
    if (club && (!selectedClub || club === selectedClub)) {
      const assigned = clubRoles.get(club) ?? new Set<string>();
      assigned.add(role.role);
      clubRoles.set(club, assigned);
    }
  }
  const subscriptions = await readIdBatches([...clubRoles.keys()], ids => rows(client.from("club_subscriptions")
    .select("club_id, is_pro, is_pro_football, admin_pro_override, admin_pro_football_override, expires_at")
    .in("club_id", ids).abortSignal(signal)));
  const clubIds = subscriptions.filter(sub => isClubSubscriptionActive(sub)).map(sub => sub.club_id);
  if (!clubIds.length) return { clubIds, canSend: false };
  if (ownRoles.some(role => role.role === "app_admin")) return { clubIds, canSend: true };

  const settings = await readIdBatches(clubIds, ids => rows(client.from("club_dm_settings")
    .select("club_id, dm_enabled, allowed_roles").in("club_id", ids).abortSignal(signal)));
  const settingsByClub = new Map(settings.map(setting => [setting.club_id, setting]));
  const canSend = clubIds.some(club => {
    const setting = settingsByClub.get(club);
    const allowed = setting?.allowed_roles ?? defaultDmRoles;
    return setting?.dm_enabled !== false && allowed.some(role => clubRoles.get(club)?.has(role));
  });
  return { clubIds, canSend };
}

/** Single-DM picker scopes come from the same database policy as the send. */
export async function readEmailProDmAccess(
  client: Pick<SupabaseClient<Database>, "from" | "rpc">,
  userId: string,
  selectedClub: string | null,
  signal: AbortSignal,
) {
  const { data: scopes, error } = await client.rpc("read_my_pro_dm_scopes").abortSignal(signal);
  // The web build can roll out before the email database migration.
  if (error?.code === "PGRST202") return readEmailPickerAccess(client, userId, selectedClub, signal);
  if (error) throw error;
  const selected = (scopes ?? []).filter(scope => !selectedClub || scope.club_id === selectedClub);
  const sendable = selected.filter(scope => scope.can_send);
  return {
    clubIds: [...new Set((sendable.length ? sendable : selected).map(scope => scope.club_id))],
    canSend: sendable.length > 0,
  };
}

/** Supabase RLS still decides which role rows and profiles the caller can read. */
export async function readEmailPickerMembers(client: Client, userId: string, clubIds: readonly string[], signal: AbortSignal) {
  const [clubs, teams, clubRoles, leagues, admins] = await Promise.all([
    readIdBatches(clubIds, ids => rows(client.from("clubs").select("id, name").in("id", ids).abortSignal(signal))),
    readIdBatches(clubIds, ids => readPages((start, end) => rows(client.from("teams").select("id, name, club_id")
      .in("club_id", ids).order("id").range(start, end).abortSignal(signal)))),
    readIdBatches(clubIds, ids => readPages((start, end) => rows(client.from("user_roles").select(roleFields)
      .in("club_id", ids).neq("user_id", userId).order("id").range(start, end).abortSignal(signal)))),
    readIdBatches(clubIds, ids => readPages((start, end) => rows(client.from("mini_leagues").select("id, club_id")
      .in("club_id", ids).order("id").range(start, end).abortSignal(signal)))),
    readPages((start, end) => rows(client.from("user_roles").select("user_id").eq("role", "app_admin")
      .order("id").range(start, end).abortSignal(signal))),
  ]);
  const [teamRoles, leagueParents] = await Promise.all([
    readIdBatches(teams.map(team => team.id), ids => readPages((start, end) => rows(client.from("user_roles").select(roleFields)
      .in("team_id", ids).is("club_id", null).neq("user_id", userId).order("id").range(start, end).abortSignal(signal)))),
    readIdBatches(leagues.map(league => league.id), ids => readPages((start, end) => rows(client.from("mini_league_players")
      .select("parent_user_id, mini_league_id").in("mini_league_id", ids).not("parent_user_id", "is", null)
      .order("id").range(start, end).abortSignal(signal)))),
  ]);

  const chosenClubs = new Set(clubIds);
  const adminIds = new Set(admins.map(admin => admin.user_id));
  const teamById = new Map(teams.map(team => [team.id, team]));
  const leagueClubById = new Map(leagues.map(league => [league.id, league.club_id]));
  const clubNameById = new Map(clubs.map(club => [club.id, club.name]));
  const members = new Map<string, { clubs: Set<string>; teams: Set<string>; roles: Set<string> }>();
  function add(id: string, club: string, role: string, team?: string | null) {
    if (id === userId || role === "app_admin" || adminIds.has(id) || !chosenClubs.has(club)) return;
    const member = members.get(id) ?? { clubs: new Set<string>(), teams: new Set<string>(), roles: new Set<string>() };
    member.clubs.add(club);
    member.roles.add(role);
    if (team && teamById.get(team)?.club_id === club) member.teams.add(team);
    members.set(id, member);
  }
  for (const role of [...clubRoles, ...teamRoles]) {
    const club = roleClub(role, teamById);
    if (club) add(role.user_id, club, role.role, role.team_id);
  }
  for (const row of leagueParents) {
    const club = leagueClubById.get(row.mini_league_id);
    if (row.parent_user_id && club) add(row.parent_user_id, club, "parent");
  }
  const ids = [...members.keys()];
  if (!ids.length) return { users: [], clubs, teams };

  const [profiles, children, conversations] = await Promise.all([
    readIdBatches(ids, batch => rows(client.from("profiles").select("id, display_name, avatar_url, last_seen_at")
      .in("id", batch).abortSignal(signal))),
    readIdBatches(ids, batch => readPages((start, end) => rows(client.from("children").select("name, parent_id")
      .in("parent_id", batch).order("id").range(start, end).abortSignal(signal)))),
    readPages((start, end) => rows(client.from("direct_conversations").select("participant_1, participant_2")
      .or(`participant_1.eq.${userId},participant_2.eq.${userId}`).order("id").range(start, end).abortSignal(signal))),
  ]);
  const childrenByParent = new Map<string, string[]>();
  for (const child of children) {
    if (!child.parent_id || !child.name) continue;
    const names = childrenByParent.get(child.parent_id) ?? [];
    names.push(child.name);
    childrenByParent.set(child.parent_id, names);
  }
  const priorPartners = new Set(conversations.map(row => row.participant_1 === userId ? row.participant_2 : row.participant_1));
  const users = profiles.flatMap(profile => {
    const member = members.get(profile.id);
    if (!member) return [];
    return [{
      ...profile,
      shared_clubs: [...member.clubs].flatMap(id => clubNameById.get(id) ?? []),
      club_ids: [...member.clubs],
      team_ids: [...member.teams],
      roles: [...member.roles],
      children_names: childrenByParent.get(profile.id) ?? [],
      has_prior_dm: priorPartners.has(profile.id),
    }];
  });
  return { users, clubs, teams };
}
