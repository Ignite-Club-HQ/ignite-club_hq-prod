import { timeChatOperation } from "@/lib/chatOpenTrace";
import type { DeferInboxWork, InboxWork } from "./inboxDeferredWork";
import * as fixtureData from "@/lab/fixtureDataLayer";
import { cacheMessagesPageData, getCachedMessagesPageData } from "@/lib/messagesPageCache";
import {
  cacheProfiles,
  fetchProfilesWithCache,
  getProfileFromCache,
  selectCachedProfilesByIds,
} from "@/lib/profileCache";
import { strictIcpActive } from "@/live/strictIcpTransport";
import type { FeatureBackendContext } from "@/live/featureRouter";
import { getCurrentInternetIdentity } from "@/live/internetIdentityAuth";
import { getActiveIcpTarget } from "@/live/targetRegistry";
import { batched } from "@/live/features/batching";
import { readDmInboxName } from "@/live/privateChat/dmInboxNameHandoff";
import { capturePrivateProfileSession } from "@/live/privateProfileSession";
import { listLiveProfilesByIds } from "@/live/features/identityAccessClient";
import { getLiveMyRoleGrants, listLiveMembershipTeams } from "@/live/features/membership";
import { listLiveGroupsByClub, readLiveGroupInbox, readLiveInboxMessagePreviews } from "@/live/features/messaging";
import type { ThreadPreviewRef } from "@/live/threadPreviewMemory";
import { inboxWireVersion } from "@/live/inboxWireVersion";
import { readClubsInOwnGroups, settleAll } from "@/live/crossGroupClubs";
import { readContentInScope } from "@/live/contentRouting";
import { readMembershipInScope } from "@/live/membershipRouting";
import { resolveInboxAuthorNames, toInboxPreviewMessage } from "./inboxPreviewHydration";
import { isRememberedSupportPeer } from "@/lib/systemUser";
import { unwrapCandid } from "@/live/features/candid";
import { beginDmInboxNameHandoff } from "@/live/privateChat/dmInboxNameHandoff";
import { encryptedDmMailbox } from "@/live/privateChat/encryptedPreviewMemory";
import { uniqueGroupSummaries } from "./uniqueGroupSummaries";
import { hideEmptyDefaultCopies } from "./hideEmptyDefaultCopies";

/**
 * A partly failed club/team read is not a smaller authoritative inventory.
 * Reject so React Query keeps the last complete inbox and retries, instead of
 * silently dropping chats whose club failed to load.
 */
export function completeValues<T>(settled: { values: T[]; failed: number }): T[] {
  if (settled.failed > 0) throw new Error(`Inbox refresh incomplete: ${settled.failed} read(s) failed`);
  return settled.values;
}

async function getIcpFeatureBackendContext(): Promise<FeatureBackendContext> {
  const identity = await getCurrentInternetIdentity();
  if (!identity) throw new Error("Internet Identity session required");
  return { identity, target: getActiveIcpTarget() };
}

// Club, team and group directories often need the same club profiles at
// the same time. Share only the in-flight, account-scoped directory read.
type InboxClubRows = Awaited<ReturnType<typeof readClubsInOwnGroups>>["values"];
const inboxClubReads = new WeakMap<FeatureBackendContext["identity"], Map<string, Promise<InboxClubRows>>>();

function readInboxClubs(ctx: FeatureBackendContext, clubIds: string[]) {
  const key = JSON.stringify([ctx.target, [...clubIds].sort()]);
  let pending = inboxClubReads.get(ctx.identity);
  if (!pending) {
    pending = new Map();
    inboxClubReads.set(ctx.identity, pending);
  }
  const existing = pending.get(key);
  if (existing) return existing;
  const read = readClubsInOwnGroups(ctx, clubIds).then(completeValues).finally(() => pending.delete(key));
  pending.set(key, read);
  return read;
}

type LivePreview = Awaited<ReturnType<typeof readLiveInboxMessagePreviews>> extends Map<string, infer Row> ? Row : never;

async function readIcpInboxPreviews(
  ctx: FeatureBackendContext,
  scopes: ReadonlyArray<readonly [scopeId: string, clubId: string]>,
) {
  const byClub = new Map<string, string[]>();
  for (const [id, clubId] of scopes) {
    const ids = byClub.get(clubId) ?? [];
    ids.push(id);
    byClub.set(clubId, ids);
  }
  const owners = await Promise.all([...byClub].map(async ([clubId, ids]) => {
    try {
      const target = await readContentInScope(ctx, "messaging", { clubId }, async scoped => scoped);
      return { target, ids };
    } catch { return undefined; /* Preserve other authorized scopes. */ }
  }));
  const rows = await Promise.all(owners.flatMap(owner => {
    if (!owner) return [];
    const { target, ids } = owner;
    return ids.map(async id => {
      const preview = await batched<FeatureBackendContext, LivePreview | undefined>(
        target, "messaging:inbox-latest-by-scope", id,
        async () => ({ actor: target }),
        (ctx, ids) => readLiveInboxMessagePreviews(ctx, ids),
        async (ctx, id) => (await readLiveInboxMessagePreviews(ctx, [id])).get(id),
      );
      return [id, preview] as const;
    });
  }));
  return new Map(rows.flatMap(([id, preview]) => preview ? [[id, preview] as const] : []));
}

/** Reuse the ciphertext just read for the latest inbox row. Warm one key per
 * chat category so a fresh sign-in never unlocks every conversation. */
function warmLatestEncryptedPreview(previews: Iterable<LivePreview>, kind: InboxWork, defer?: DeferInboxWork) {
  let latest: LivePreview | undefined;
  for (const row of previews) {
    if (row.unlock && (!latest || latest.message.created_at_ms < row.message.created_at_ms)) latest = row;
  }
  const unlock = latest?.unlock;
  if (!unlock) return;
  const warm = () => { void unlock().catch(() => undefined); };
  if (defer) defer(kind, warm);
  else warm();
}

/** Read the newest message for each member club or team from its owning group. */
async function fetchIcpLatestMessagesByScope(
  ctx: FeatureBackendContext,
  scopes: ReadonlyArray<readonly [scopeId: string, clubId: string]>,
  kind: "club_preview" | "team_preview",
  defer?: DeferInboxWork,
): Promise<Record<string, InboxPreview>> {
  if (scopes.length === 0) return {};
  // Read known member scopes directly: legacy club chats have inferred kinds,
  // and the recent rail is capped. Message reads enforce canister access.

  const latestByScope = await readIcpInboxPreviews(ctx, scopes);
  warmLatestEncryptedPreview(latestByScope.values(), kind, defer);

  const senderIds = Array.from(new Set(
    Array.from(latestByScope.values()).map(({ message }) => message.sender.toText()),
  ));
  // Missing sender names must not discard successfully fetched photos.
  const profiles = senderIds.length > 0 ? await listLiveProfilesByIds(ctx, senderIds).catch(() => []) : [];
  const nameByPrincipal: Record<string, string> = {};
  for (const profile of profiles as any[]) {
    const principalText = profile.account_id ?? profile.principal?.toText?.() ?? profile.id;
    if (principalText && profile.display_name) nameByPrincipal[principalText] = profile.display_name;
  }

  const latestMessages: Record<string, InboxPreview> = {};
  for (const [scopeId, { message, encrypted_thread_preview }] of latestByScope) {
    const attachment = message.attachment[0];
    latestMessages[scopeId] = {
      text: message.body.trim(),
      wireVersion: inboxWireVersion(message),
      author: nameByPrincipal[message.sender.toText()] ?? "",
      created_at: new Date(Number(message.created_at_ms)).toISOString(),
      image_url: attachment?.kind === "image" ? (attachment.url[0] ?? attachment.ref_id) : null,
      ...(encrypted_thread_preview && { encrypted_thread_preview }),
    };
  }
  return latestMessages;
}

export interface InboxClub {
  id: string;
  name: string;
  logo_url: string | null;
  sport: string | null;
}

export interface InboxTeam {
  id: string;
  name: string;
  logo_url: string | null;
  deleted_at?: string | null;
  clubs: {
    id: string;
    name: string;
    logo_url: string | null;
    sport: string | null;
    deleted_at?: string | null;
    purged_at?: string | null;
  };
}

type InboxPreview = {
  text: string;
  author: string;
  created_at: string;
  image_url?: string | null;
  is_announcement?: boolean;
  encrypted_thread_preview?: ThreadPreviewRef;
  wireVersion?: string;
};

interface InboxDataClient {
  from: (table: string) => any;
  // PromiseLike: SupabaseClient.rpc returns a PostgREST builder (thenable),
  // not a native Promise.
  rpc: (functionName: string, parameters: Record<string, unknown>) => PromiseLike<any>;
}

// Scope only after the authoritative caller-grant read. A filter must never
// cause a different club to be looked up without verified membership.
const inboxGrantReads = new WeakMap<FeatureBackendContext["identity"], Map<string, ReturnType<typeof getLiveMyRoleGrants>>>();

function readInboxRoleGrants(ctx: FeatureBackendContext, clubId?: string) {
  let byScope = inboxGrantReads.get(ctx.identity);
  if (!byScope) {
    byScope = new Map();
    inboxGrantReads.set(ctx.identity, byScope);
  }
  const key = JSON.stringify([ctx.target, clubId]);
  const pending = byScope.get(key);
  if (pending) return pending;
  const read = timeChatOperation(clubId ? "inbox_selected_club_grants" : "inbox_all_clubs_grants", "icp", () =>
    clubId ? readMembershipInScope(ctx, { clubId }, async scoped =>
      (await getLiveMyRoleGrants(scoped, { overlapBaseRead: true })).filter(grant => inboxGrantClub(grant) === clubId))
      : getLiveMyRoleGrants(ctx, { overlapBaseRead: true }));
  const active = read.finally(() => byScope.delete(key));
  byScope.set(key, active);
  return active;
}

function inboxGrantClub(grant: { club?: readonly string[]; club_id?: string | readonly string[] }): string | undefined {
  return grant.club?.[0] ?? (typeof grant.club_id === "string" ? grant.club_id : grant.club_id?.[0]);
}

export async function fetchMemberClubsWithMessages(
  client: InboxDataClient,
  userId: string,
  useIcpLab: boolean,
  defer?: DeferInboxWork,
  clubId?: string,
  onDirectory?: (data: { clubs: InboxClub[]; latestMessages: Record<string, InboxPreview> }) => void,
) {
  if (strictIcpActive()) {
    const ctx = await getIcpFeatureBackendContext();
    if (ctx.identity.getPrincipal().toText() !== userId) throw new Error("Inbox account changed");
    const roleGrants = await readInboxRoleGrants(ctx, clubId);
    // club_domain RoleGrant is { club, team, role, user } — candid opt fields
    // arrive as [] | [string].
    const clubIds = [...new Set(
      roleGrants.map(inboxGrantClub).filter(Boolean),
    )] as string[];
    if (clubIds.length === 0) return { clubs: [] as InboxClub[], latestMessages: {} };
    const toInboxClubs = (rows: Awaited<ReturnType<typeof readClubsInOwnGroups>>["values"]): InboxClub[] =>
      rows.map(club => ({
        id: club.id,
        name: club.name,
        logo_url: club.logo_url?.[0] ?? null,
        sport: null,
      }));
    const [clubs, previews] = await Promise.all([
      timeChatOperation("inbox_club_directory", "icp", () => readInboxClubs(ctx, clubIds)).then(rows => {
        const clubs = toInboxClubs(rows);
        onDirectory?.({ clubs, latestMessages: {} });
        return clubs;
      }),
      timeChatOperation("inbox_club_previews", "icp", () => fetchIcpLatestMessagesByScope(ctx, clubIds.map(id => [id, id]), "club_preview", defer)),
    ]);
    const latestMessages = Object.fromEntries(clubs.flatMap(club => previews[club.id] ? [[club.id, previews[club.id]]] : []));
    return { clubs, latestMessages };
  }
  if (useIcpLab) {
    const snapshot = fixtureData.getLocalLabMessagesSnapshot(userId);
    return {
      clubs: snapshot.memberClubs,
      latestMessages: snapshot.latestClubMessages,
    };
  }

  const { data: roles, error: rolesError } = await client
    .from("user_roles")
    .select("club_id")
    .eq("user_id", userId)
    .not("club_id", "is", null);

  if (rolesError) throw rolesError;
  if (!roles || roles.length === 0) return { clubs: [] as InboxClub[], latestMessages: {} };

  const clubIds = [...new Set(roles.map((role) => role.club_id).filter(Boolean))];
  const { data } = await client
    .from("clubs")
    .select("id, name, logo_url, sport")
    .in("id", clubIds)
    .is("deleted_at", null)
    .neq("kind", "shell");
  const clubs = data as InboxClub[];
  const latestMessages: Record<string, InboxPreview> = {};

  try {
    const { data: rpcRows, error: rpcError } = await client.rpc(
      "get_inbox_latest_club_messages",
      { _club_ids: clubIds },
    );
    if (rpcError) throw rpcError;
    for (const row of (rpcRows ?? []) as any[]) {
      latestMessages[row.club_id] = {
        text: row.text,
        author: row.author_display_name ?? "",
        created_at: row.created_at,
        image_url: row.image_url,
      };
    }
    return { clubs, latestMessages };
  } catch {
    const messageRows = await Promise.all(
      clubs.map(async (club) => {
        const { data: message } = await client
          .from("club_messages")
          .select("text, created_at, image_url, author_id")
          .eq("club_id", club.id)
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        return { clubId: club.id, message };
      }),
    );
    const authorNameById = await resolveInboxAuthorNames(messageRows.map((row) => row.message));
    for (const { clubId, message } of messageRows) {
      if (message) latestMessages[clubId] = toInboxPreviewMessage(message, authorNameById);
    }
    return { clubs, latestMessages };
  }
}

export async function fetchTeamsWithMessages(
  client: InboxDataClient,
  userId: string,
  useIcpLab: boolean,
  defer?: DeferInboxWork,
  clubId?: string,
  onDirectory?: (data: { teams: InboxTeam[]; latestMessages: Record<string, InboxPreview> }) => void,
) {
  if (strictIcpActive()) {
    const ctx = await getIcpFeatureBackendContext();
    if (ctx.identity.getPrincipal().toText() !== userId) throw new Error("Inbox account changed");
    const roleGrants = await readInboxRoleGrants(ctx, clubId);
    // club_domain RoleGrant is { club, team, role, user } — candid opt fields
    // arrive as [] | [string].
    const teamIds = [...new Set(
      (roleGrants as any[]).map((grant) => grant.team?.[0] ?? grant.team_id?.[0]).filter(Boolean),
    )] as string[];
    // The personal inbox lists team memberships. A club-wide admin role
    // still permits any existing management entry points outside this list.
    const clubIds = [...new Set(roleGrants.flatMap(grant => grant.team?.length ? grant.club : []))];
    if (teamIds.length === 0 || clubIds.length === 0) return { teams: [] as InboxTeam[], latestMessages: {} };
    const memberTeamIds = new Set(teamIds);
    const teamScopes = roleGrants.flatMap(grant => {
      const [team] = grant.team;
      const [club] = grant.club;
      return team && club ? [[team, club] as const] : [];
    });
    const directory = timeChatOperation("inbox_team_directory", "icp", async () => {
      const [allClubs, lists] = await Promise.all([
        readInboxClubs(ctx, clubIds),
        settleAll(clubIds.map(clubId => readMembershipInScope(ctx, { clubId },
          scoped => listLiveMembershipTeams(scoped, clubId)))).then(completeValues),
      ]);
      const rows = lists.flat().filter(team => memberTeamIds.has(team.id) && team.deleted_at_ms?.[0] === undefined);
      const clubById = new Map((allClubs as any[]).map((club) => [club.id, club]));
      const teams: InboxTeam[] = [];
      for (const team of rows) {
        const club = clubById.get(team.club_id);
        if (!club || club.deleted_at_ms?.[0] !== undefined) continue;
        teams.push({
          id: team.id,
          name: team.name,
          logo_url: team.logo_url?.[0] ?? null,
          clubs: {
            id: club.id,
            name: club.name,
            logo_url: club.logo_url?.[0] ?? null,
            sport: null,
          },
        });
      }
      onDirectory?.({ teams, latestMessages: {} });
      return teams;
    });
    const [teams, previews] = await Promise.all([directory,
      timeChatOperation("inbox_team_previews", "icp", () => fetchIcpLatestMessagesByScope(ctx, teamScopes, "team_preview", defer)),
    ]);
    const latestMessages = Object.fromEntries(teams.flatMap(team => previews[team.id] ? [[team.id, previews[team.id]]] : []));
    return { teams, latestMessages };
  }
  if (useIcpLab) {
    const snapshot = fixtureData.getLocalLabMessagesSnapshot(userId);
    return { teams: snapshot.teams, latestMessages: snapshot.latestTeamMessages };
  }

  const { data: roles, error: rolesError } = await client
    .from("user_roles")
    .select("team_id")
    .eq("user_id", userId)
    .not("team_id", "is", null);
  if (rolesError) throw rolesError;

  const teamIds = roles.map((role) => role.team_id).filter(Boolean);
  if (teamIds.length === 0) return { teams: [] as InboxTeam[], latestMessages: {} };

  const { data, error } = await client
    .from("teams")
    .select(`
      id,
      name,
      logo_url,
      deleted_at,
      clubs!club_id (id, name, logo_url, sport, deleted_at, purged_at)
    `)
    .in("id", teamIds)
    .is("deleted_at", null);
  if (error) throw error;

  const teams = ((data || []) as InboxTeam[]).filter((team) =>
    !team.deleted_at && !team.clubs?.deleted_at && !team.clubs?.purged_at,
  );
  const activeTeamIds = teams.map((team) => team.id);
  if (activeTeamIds.length === 0) return { teams: [] as InboxTeam[], latestMessages: {} };

  const latestMessages: Record<string, InboxPreview> = {};
  try {
    const { data: rpcRows, error: rpcError } = await client.rpc(
      "get_inbox_latest_team_messages",
      { _team_ids: activeTeamIds },
    );
    if (rpcError) throw rpcError;
    for (const row of (rpcRows ?? []) as any[]) {
      const isAnnouncement = !!(row.is_club_announcement && row.club_announcement_name);
      latestMessages[row.team_id] = {
        text: row.text,
        author: isAnnouncement ? row.club_announcement_name : (row.author_display_name ?? ""),
        created_at: row.created_at,
        image_url: row.image_url,
        is_announcement: isAnnouncement,
      };
    }
    return { teams, latestMessages };
  } catch {
    const messageRows = await Promise.all(
      teams.map(async (team) => {
        const { data: message } = await client
          .from("team_messages")
          .select("text, created_at, image_url, author_id, is_club_announcement, club_announcement_name")
          .eq("team_id", team.id)
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        return { teamId: team.id, message };
      }),
    );
    const authorNameById = await resolveInboxAuthorNames(
      messageRows.map((row) => row.message),
      (message) => !(message.is_club_announcement && message.club_announcement_name),
    );
    for (const { teamId, message } of messageRows) {
      if (message) latestMessages[teamId] = toInboxPreviewMessage(message, authorNameById);
    }
    return { teams, latestMessages };
  }
}

const staffRoomRepairs = new WeakMap<FeatureBackendContext["identity"], Map<string, {
  until: number;
  result: ReturnType<typeof readLiveGroupInbox>;
}>>();

function repairStaffRooms(ctx: FeatureBackendContext, clubId: string) {
  let repairs = staffRoomRepairs.get(ctx.identity);
  if (!repairs) {
    repairs = new Map();
    staffRoomRepairs.set(ctx.identity, repairs);
  }
  const key = JSON.stringify([ctx.target, clubId]);
  const recent = repairs.get(key);
  if (recent && recent.until > Date.now()) return Promise.resolve(null);
  const result = readContentInScope(ctx, "messaging", { clubId },
    scoped => readLiveGroupInbox(scoped, clubId, true));
  repairs.set(key, { until: Date.now() + 60_000, result });
  void result.catch(() => { if (repairs.get(key)?.result === result) repairs.delete(key); });
  if (repairs.size > 100) {
    const first = repairs.keys().next().value;
    if (first !== undefined) repairs.delete(first);
  }
  return result;
}

/**
 * Secure-sign-in counterpart of the chat_groups read: club groups live on
 * messaging_domain. Also self-heals the default Coaches / Team Admins / Club
 * Committee chats for clubs the user administers (idempotent, once per session).
 */
type GroupInbox = { groups: any[]; latestMessages: Record<string, InboxPreview> };

async function fetchIcpChatGroupsWithMessages(defer?: DeferInboxWork, clubId?: string, onRepair?: () => void, onDirectory?: (data: GroupInbox) => void) {
  const sessionActive = capturePrivateProfileSession();
  const ctx = await getIcpFeatureBackendContext();
  const roleGrants = await readInboxRoleGrants(ctx, clubId);
  const clubOf = inboxGrantClub;
  const clubIds = [...new Set(roleGrants.map(clubOf).filter(Boolean))] as string[];
  if (clubIds.length === 0) return { groups: [] as any[], latestMessages: {} as Record<string, InboxPreview> };
  const staffClubIds = new Set(roleGrants.filter(g =>
    ["coach", "team_admin", "committee_member", "club_admin"].includes(g.role),
  ).map(clubOf));
  const clubProfiles = readInboxClubs(ctx, clubIds);
  const completed = new Map<string, Awaited<ReturnType<typeof readClubInbox>>>();
  async function readClubInbox(clubId: string) {
    return readContentInScope(ctx, "messaging", { clubId }, async scoped => {
      const bundled = await readLiveGroupInbox(scoped, clubId, (!defer || !onRepair) && staffClubIds.has(clubId));
      if (bundled) return {
        directory: bundled.map(({ row }) => ({ row, clubId })),
        previews: bundled.flatMap(({ row, preview }) => preview ? [[row.conversationId, preview] as const] : []),
      };
      const rows = await listLiveGroupsByClub(scoped, clubId);
      const directory = rows
        .filter(row => row.isMember && !row.teamId && row.kind === "group" && row.conversationId !== clubId)
        .map(row => ({ row, clubId }));
      const previews = await readLiveInboxMessagePreviews(scoped, directory.map(({ row }) => row.conversationId));
      return { directory, previews: [...previews] };
    });
  }
  type ClubGroupInbox = Awaited<ReturnType<typeof readClubInbox>>;
  function mergeClubs(parts: ClubGroupInbox[]) {
    return {
      memberships: parts.flatMap(part => part.directory),
      previews: new Map<string, LivePreview>(parts.flatMap(part => part.previews)),
    };
  }
  const reads = clubIds.map(async id => {
    const part = await readClubInbox(id);
    if (onDirectory && clubIds.length > 1) {
      const clubs = await clubProfiles;
      sessionActive();
      completed.set(id, part);
      const { inbox } = buildInbox(clubs, mergeClubs([...completed.values()]));
      rememberGroups(inbox.groups);
      onDirectory(inbox);
    }
    return part;
  });
  const [liveClubs, parts] = await Promise.all([clubProfiles, Promise.all(reads)]);
  const data = mergeClubs(parts);
  const { memberships } = data;
  if (defer && onRepair && staffClubIds.size) {
    defer("group_membership_repair", () => {
      try { sessionActive(); } catch { return; }
      const known = new Set(memberships.map(({ row }) => row.conversationId));
      const repairClubs = clubIds.filter(id => staffClubIds.has(id));
      void Promise.all(repairClubs.map(id => repairStaffRooms(ctx, id).catch(() => null))).then(parts => {
        sessionActive();
        if (parts.some(rows => rows?.some(({ row }) => !known.has(row.conversationId)))) onRepair();
      }).catch(() => undefined);
    });
  }
  const adminClubIds = new Set(roleGrants.filter(g => g.role === "club_admin").map(clubOf));
  const managedClubs = liveClubs.filter(club => adminClubIds.has(club.id));
  if (managedClubs.length > 0) {
    const upkeep = () => {
      void import("@/live/defaultClubChats").then(({ ensureLiveDefaultClubChats }) =>
        Promise.all(managedClubs.map(async club => {
          const failed = await readContentInScope(ctx, "messaging", { clubId: club.id },
            scoped => ensureLiveDefaultClubChats(scoped, club.id));
          if (failed.length) console.warn("[inbox] default club chat upkeep incomplete", { club: club.id, failed });
        })),
      ).catch((error: unknown) => console.warn("[inbox] default club chat upkeep failed", error));
    };
    if (defer) defer("group_upkeep", upkeep);
    else upkeep();
  }
  function buildInbox(clubs: InboxClubRows, { memberships, previews }: ReturnType<typeof mergeClubs>) {
    const clubById = new Map(clubs.map(club => [club.id, club]));
    const groups = uniqueGroupSummaries(memberships.flatMap(({ row, clubId }) => {
      const club = clubById.get(clubId);
      if (!club) return [];
      return [{
        id: row.conversationId, name: row.name, description: row.description, avatar_url: row.avatar,
        club_id: clubId, team_id: null, mini_league_id: null, allowed_roles: [],
        created_at: new Date(Number(club.created_at_ms ?? 0)).toISOString(),
        deleted_at: null, teams: null,
        clubs: { name: club.name, logo_url: club.logo_url?.[0] ?? null, deleted_at: null, purged_at: null },
      }];
    }));
    const groupIds = new Set(groups.map(group => group.id));
    const latestMessages: Record<string, InboxPreview> = {};
    const protectedPreviews: LivePreview[] = [];
    for (const [id, preview] of previews) {
      if (!groupIds.has(id)) continue;
      const { message, encrypted_thread_preview } = preview;
      if (preview.unlock) protectedPreviews.push(preview);
      const att = message.attachment[0];
      latestMessages[id] = {
        text: message.body.trim(),
        wireVersion: inboxWireVersion(message),
        author: "",
        created_at: new Date(Number(message.created_at_ms)).toISOString(),
        image_url: att?.kind === "image" ? (att.url[0] ?? att.ref_id) : null,
        ...(encrypted_thread_preview && { encrypted_thread_preview }),
      };
    }
    return { inbox: { groups: hideEmptyDefaultCopies(groups, (id) => !!latestMessages[id]), latestMessages }, protectedPreviews };
  }

  function rememberGroups(groups: ReturnType<typeof buildInbox>["inbox"]["groups"]) {
    void import("@/live/groupDispatch").then(({ clubDispatch }) => {
      sessionActive();
      return clubDispatch.remember("conversation", groups.map(group => [group.id, group.club_id] as const));
    }).catch(() => undefined);
  }

  const { inbox, protectedPreviews } = buildInbox(liveClubs, data);
  rememberGroups(inbox.groups);
  warmLatestEncryptedPreview(protectedPreviews, "group_preview", defer);
  return inbox;
}

export async function fetchChatGroupsWithMessages(client: InboxDataClient, userId: string, defer?: DeferInboxWork, clubId?: string, onRepair?: () => void, onDirectory?: (data: GroupInbox) => void) {
  if (strictIcpActive()) return fetchIcpChatGroupsWithMessages(defer, clubId, onRepair, onDirectory);
  let accessibleIds: string[] | null = null;
  try {
    if (typeof window === "undefined" || window.localStorage.getItem("msg_accessible_ids_rpc") !== "0") {
      const { data: ids, error: idsError } = await client.rpc(
        "get_my_accessible_chat_group_ids",
        { _user_id: userId },
      );
      if (!idsError && Array.isArray(ids)) accessibleIds = ids as string[];
    }
  } catch {
    accessibleIds = null;
  }

  if (accessibleIds && accessibleIds.length === 0) return { groups: [], latestMessages: {} };

  let query = client
    .from("chat_groups")
    .select("*, teams(name, deleted_at), clubs!club_id(name, logo_url, deleted_at, purged_at), mini_leagues:mini_league_id(name)")
    .is("deleted_at", null)
    .order("created_at", { ascending: false });
  if (accessibleIds) query = query.in("id", accessibleIds);
  const { data, error } = await query;
  if (error) throw error;

  const groups = ((data || []) as any[]).filter((group) =>
    !group.deleted_at
    && !group.clubs?.deleted_at
    && !group.clubs?.purged_at
    && !group.teams?.deleted_at,
  );
  const latestMessages: Record<string, InboxPreview> = {};
  const groupIds = groups.map((group) => group.id);
  if (groupIds.length > 0) {
    try {
      const { data: rpcRows, error: rpcError } = await client.rpc(
        "get_inbox_latest_group_messages",
        { _group_ids: groupIds },
      );
      if (rpcError) throw rpcError;
      for (const row of (rpcRows ?? []) as any[]) {
        latestMessages[row.group_id] = {
          text: row.text,
          author: row.author_display_name ?? "",
          created_at: row.created_at,
          image_url: row.image_url,
        };
      }
      return { groups, latestMessages };
    } catch {
      // Use the per-group compatibility query below when the RPC is unavailable.
    }
  }

  const messageRows = await Promise.all(
    groups.map(async (group) => {
      const { data: message } = await client
        .from("group_messages")
        .select("text, created_at, image_url, author_id")
        .eq("group_id", group.id)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return { groupId: group.id, message };
    }),
  );
  const authorNameById = await resolveInboxAuthorNames(messageRows.map((row) => row.message));
  for (const { groupId, message } of messageRows) {
    if (message) latestMessages[groupId] = toInboxPreviewMessage(message, authorNameById);
  }
  return { groups, latestMessages };
}

/**
 * Secure-sign-in DMs: each club's messaging group reports the caller's own
 * direct conversations; participants come from the caller-authorized DM read
 * and the other person's real saved name from the shared club-name unlock.
 */
export async function fetchIcpDirectConversations(userId: string, getPreviousConversations: () => any[] | undefined, selectedClub?: string, onDirectory?: (rows: any[]) => void) {
  const handOffName = beginDmInboxNameHandoff();
  let mailbox: string | undefined;
  const requireCurrentSession = capturePrivateProfileSession();
  const ctx = await getIcpFeatureBackendContext();
  requireCurrentSession();
  const me = ctx.identity.getPrincipal().toText();
  if (me !== userId) throw new Error("DM inbox session changed");
  // Started now, awaited only by the name stage, so it overlaps DM discovery.
  const clubIdsPromise = readInboxRoleGrants(ctx, selectedClub).then(grants =>
    [...new Set(grants.map(inboxGrantClub).filter((id): id is string => !!id))]);
  clubIdsPromise.catch(() => undefined);
  // Start club roster reads alongside DM discovery, not after it. Keep each
  // club's outcome isolated; these reads locate names, never authorize DMs.
  const rosterReads = (selectedClub ? clubIdsPromise : clubIdsPromise.catch(() => [])).then(async clubIds => {
    const { readLiveMessagingRosterIds } = await import("@/live/messagingCandidates");
    requireCurrentSession();
    return clubIds.map(async clubId => {
      try {
        const members = await readLiveMessagingRosterIds(ctx, clubId, !!selectedClub);
        requireCurrentSession();
        return { clubId, members };
      } catch (error) {
        if (selectedClub) throw error;
        return { clubId, members: new Set<string>() };
      }
    });
  });
  void rosterReads.then(reads => { for (const read of reads) void read.catch(() => undefined); }, () => undefined);
  const [{ readMyRecentLiveConversations, getLiveDirectConversation }, { withFeatureBackend },
    { isNativeDmTarget }, { encryptedInboxPreviewMetadata }] = await Promise.all([
    import("@/live/features/messaging"),
    import("@/live/featureRouter"),
    import("@/live/privateChat/automaticSetup"),
    import("@/live/privateChat/latestInboxPreview"),
  ]);
  const found = new Map<string, { clubId: string | null; other: string; sharedClubs: string[];
    activity?: { timestamp: number; count: number } }>();
  await withFeatureBackend("messaging", {
    supabase: async () => { throw new Error("Internet Identity session required"); },
    icp: async scoped => {
      requireCurrentSession();
      if (scoped.identity.getPrincipal().toText() !== me) throw new Error("DM inbox session changed");
      if (isNativeDmTarget(scoped.target)) {
        const { connectLiveMessagingDomain } = await import("@/live/domains");
        const { actor } = await connectLiveMessagingDomain(scoped.target, scoped.identity);
        const rows = await unwrapCandid(actor.read_my_vetkeys_dm_inbox(100), "Read encrypted DM inbox");
        requireCurrentSession();
        mailbox = encryptedDmMailbox(scoped.target, me);
        for (const row of rows) {
          const peer = row.peer.toText();
          if (peer === me) continue;
          const timestamp = Number(row.last_message_at_ms);
          const count = Number(row.message_count);
          handOffName(mailbox, row.conversation_id, peer, undefined, count > 0);
          found.set(row.conversation_id, { clubId: null, other: peer, sharedClubs: [],
            activity: { timestamp, count } });
        }
        return;
      }
      const rows = await readMyRecentLiveConversations(scoped, 100);
      await Promise.all(rows.filter(row => row.kind === "direct").map(async row => {
        try {
          const dm = await getLiveDirectConversation(scoped, row.conversation_id);
          const other = dm.participant_1 === me ? dm.participant_2 : dm.participant_1;
          if (other && other !== me) found.set(dm.id, { clubId: null, other, sharedClubs: [] });
        } catch { /* not a two-person DM for this caller */ }
      }));
    },
  }, { shared: "person" });
  requireCurrentSession();
  if (!found.size) return [];
  const previousNames = new Map<string, any>();
  getPreviousConversations()?.forEach((c: any) => { if (c?.other_user?.id && c.other_user.display_name) previousNames.set(c.other_user.id, c.other_user); });
  const names = new Map<string, string>();
  const peers = new Set([...found.values()].map(row => row.other));
  const retainedNames = new Map<string, string>();
  if (mailbox) for (const [id, { other }] of found) {
    const peer = readDmInboxName(mailbox, id, other);
    if (peer) retainedNames.set(other, peer.display_name);
  }
  const buildResult = (publishNames: boolean) => {
    const result = [...found].filter(([, row]) => !selectedClub || row.sharedClubs.includes(selectedClub)).map(([id, v]) => {
      const last = v.activity
        ? encryptedInboxPreviewMetadata(v.activity.timestamp, v.activity.count)
        : null;
      const support = !v.sharedClubs.length && isRememberedSupportPeer(me, v.other);
      const freshName = names.get(v.other);
      if (publishNames && mailbox && freshName) handOffName(mailbox, id, v.other, freshName);
      const name = support ? "Ignite Support" : freshName ?? retainedNames.get(v.other) ?? previousNames.get(v.other)?.display_name ?? null;
      return {
        id,
        participant_1: me,
        participant_2: v.other,
        club_id: v.clubId,
        shared_club_ids: [...v.sharedClubs],
        created_at: last?.created_at ?? new Date(0).toISOString(),
        updated_at: new Date(v.activity?.timestamp ?? 0).toISOString(),
        created_by: null,
        other_user: { id: v.other, display_name: name, avatar_url: previousNames.get(v.other)?.avatar_url ?? null },
        last_message: last,
      };
    });
    return result.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  };
  // The participant inbox is already authorised. Selected-club DMs must
  // additionally wait for their shared-club roster check, not name unlocks.
  if (!selectedClub) onDirectory?.(buildResult(false));
  const { unlockClubScopedNames, unlockNamesThroughMyClubs } = await import("@/live/clubScopedNames");
  requireCurrentSession();
  const claimed = new Set<string>();
  const namesPending: Promise<void>[] = [];
  const rosters = await Promise.all((await rosterReads).map(async read => {
    const roster = await read;
    requireCurrentSession();
    const ids = [...peers].filter(id => roster.members.has(id) && !claimed.has(id));
    ids.forEach(id => claimed.add(id));
    const unresolved = ids.filter(id => !retainedNames.has(id));
    if (unresolved.length) {
      namesPending.push(unlockClubScopedNames(ctx, roster.clubId, unresolved)
        .then(rows => { requireCurrentSession(); rows.forEach((name, id) => names.set(id, name)); })
        .catch(() => { /* Keep the existing authorised name fallback. */ }));
    }
    return roster;
  }));
  // Preserve the caller's original club order for filtering and routing.
  for (const { clubId, members } of rosters) {
    for (const v of found.values()) if (members.has(v.other)) { v.sharedClubs.push(clubId); v.clubId ??= clubId; }
  }
  if (selectedClub) onDirectory?.(buildResult(false));
  await timeChatOperation("inbox_dm_names", "icp", () => Promise.all(namesPending));
  const missing = [...peers].filter(id => !names.has(id) && !retainedNames.has(id));
  if (!selectedClub && missing.length) {
    requireCurrentSession();
    try { (await unlockNamesThroughMyClubs(ctx, missing)).forEach((n, id) => names.set(id, n)); } catch { /* keep previous */ }
  }
  requireCurrentSession();
  return buildResult(true);
}

export async function fetchDirectMessageConversations({
  client,
  userId,
  cachedData,
  getPreviousConversations,
  clubId,
  onDirectory,
}: {
  client: InboxDataClient;
  userId: string;
  cachedData: ReturnType<typeof getCachedMessagesPageData>;
  getPreviousConversations: () => any[] | undefined;
  clubId?: string;
  onDirectory?: (rows: any[]) => void;
}) {
  if (strictIcpActive()) return fetchIcpDirectConversations(userId, getPreviousConversations, clubId, onDirectory);
  const { data: conversations, error } = await client
    .from("direct_conversations")
    .select("*")
    .or(`participant_1.eq.${userId},participant_2.eq.${userId}`)
    .order("updated_at", { ascending: false });
  if (error) throw error;
  if (!conversations?.length) return [];

  const otherUserIds = conversations.map((conversation: any) =>
    conversation.participant_1 === userId ? conversation.participant_2 : conversation.participant_1,
  );
  const conversationIds = conversations.map((conversation: any) => conversation.id);
  const fetchLatestMessages = async (): Promise<Map<string, any>> => {
    if (strictIcpActive()) throw new Error("Your sign-in changed. Refresh your messages.");
    try {
      const { data, error: rpcError } = await client.rpc("get_inbox_latest_dm_messages", {
        _conversation_ids: conversationIds,
      });
      if (rpcError) throw rpcError;
      return new Map((data || []).map((row: any) => [
        row.conversation_id,
        {
          text: row.text,
          image_url: row.image_url,
          created_at: row.created_at,
          author_id: row.author_id,
        },
      ]));
    } catch {
      if (strictIcpActive()) throw new Error("Your sign-in changed. Refresh your messages.");
      const messageRows = await Promise.all(
        conversations.map(async (conversation: any) => {
          const { data: message } = await client
            .from("direct_messages")
            .select("text, image_url, created_at, author_id")
            .eq("conversation_id", conversation.id)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          return { conversationId: conversation.id, message };
        }),
      );
      return new Map(messageRows.map((row) => [row.conversationId, row.message]));
    }
  };

  const [profilesMap, messageMap] = await Promise.all([
    (async () => {
      try {
        const { data } = await selectCachedProfilesByIds(otherUserIds);
        if (data?.length) cacheProfiles(data);
        const profiles = new Map<string, any>();
        const cachedAt = Date.now();
        (data ?? []).forEach((profile) => profiles.set(profile.id, { ...profile, cached_at: cachedAt }));
        return profiles;
      } catch {
        return fetchProfilesWithCache(otherUserIds, { allowStale: true, timeout: 15000 });
      }
    })(),
    fetchLatestMessages(),
  ]);
  if (strictIcpActive()) throw new Error("Your sign-in changed. Refresh your messages.");

  const previousOtherUsers = new Map<string, any>();
  getPreviousConversations()?.forEach((conversation: any) => {
    if (conversation?.other_user?.id && conversation.other_user.display_name) {
      previousOtherUsers.set(conversation.other_user.id, conversation.other_user);
    }
  });
  cachedData?.dmConversations?.forEach((conversation: any) => {
    if (
      conversation?.other_user?.id
      && conversation.other_user.display_name
      && !previousOtherUsers.has(conversation.other_user.id)
    ) {
      previousOtherUsers.set(conversation.other_user.id, conversation.other_user);
    }
  });

  const result = conversations.map((conversation: any) => {
    const otherUserId = conversation.participant_1 === userId
      ? conversation.participant_2
      : conversation.participant_1;
    const fetchedProfile = profilesMap.get(otherUserId);
    const fallbackProfile = previousOtherUsers.get(otherUserId);
    const globalCached = getProfileFromCache(otherUserId);
    const otherUser = fetchedProfile?.display_name
      ? {
          id: otherUserId,
          display_name: fetchedProfile.display_name,
          avatar_url: fetchedProfile.avatar_url ?? fallbackProfile?.avatar_url ?? globalCached?.avatar_url ?? null,
        }
      : fallbackProfile?.display_name
        ? fallbackProfile
        : globalCached
          ? {
              id: otherUserId,
              display_name: globalCached.display_name,
              avatar_url: globalCached.avatar_url ?? null,
            }
          : fetchedProfile
            ? { id: otherUserId, display_name: null, avatar_url: fetchedProfile.avatar_url ?? null }
            : null;
    return {
      ...conversation,
      other_user: otherUser,
      last_message: messageMap.get(conversation.id) || null,
    };
  });

  const dmConversationsForCache = result.map((conversation: any) => ({
    id: conversation.id,
    participant_1: conversation.participant_1,
    participant_2: conversation.participant_2,
    updated_at: conversation.updated_at,
    created_at: conversation.created_at,
    created_by: conversation.created_by ?? null,
    other_user: conversation.other_user,
  }));
  const latestDMMessages: Record<string, InboxPreview> = {};
  result.forEach((conversation: any) => {
    if (conversation.last_message) {
      latestDMMessages[conversation.id] = {
        text: conversation.last_message.text,
        author: conversation.last_message.author_id === userId
          ? "You"
          : (conversation.other_user?.display_name || ""),
        created_at: conversation.last_message.created_at,
        image_url: conversation.last_message.image_url,
      };
    }
  });
  cacheMessagesPageData(userId, { dmConversations: dmConversationsForCache, latestDMMessages });
  return result;
}
