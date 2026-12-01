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
import { capturePrivateProfileSession } from "@/live/privateProfileSession";
import { listLiveProfilesByIds } from "@/live/features/identityAccessClient";
import { getLiveMyRoleGrants, listLiveMembershipTeams } from "@/live/features/membership";
import { listLiveLatestMessagesPage } from "@/live/features/messaging";
import { readClubsInOwnGroups, settleAll } from "@/live/crossGroupClubs";
import { readContentInScope } from "@/live/contentRouting";
import { readMembershipInScope } from "@/live/membershipRouting";
import { resolveInboxAuthorNames, toInboxPreviewMessage } from "./inboxPreviewHydration";
import { isRememberedSupportPeer } from "@/lib/systemUser";
import { unwrapCandid } from "@/live/features/candid";
import { uniqueGroupSummaries } from "./uniqueGroupSummaries";
import { hideEmptyDefaultCopies } from "./hideEmptyDefaultCopies";
import type { EncryptedInboxActivity } from "@/live/privateChat/latestInboxPreview";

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

/**
 * Fetches the most recent message body for each club/team-scoped ICP
 * conversation and groups it by the scope id (the conversation id doubles
 * as the club/team id for these conversations — the same convention
 * `useUnreadMessageCounts`/`unreadMessageCounts.ts` rely on for the
 * `my_unread_counts` buckets). `recent_conversations` only reports the
 * latest sequence number, so each scope id's actual message body is fetched
 * with a one-row `list_messages_page` call cursored just before that
 * sequence.
 */
async function fetchIcpLatestMessagesByScope(
  ctx: FeatureBackendContext,
  scopeIds: ReadonlySet<string>,
  kind: "club" | "team" = "club",
): Promise<Record<string, InboxPreview>> {
  if (scopeIds.size === 0) return {};
  // Read known member scopes directly: legacy club chats have inferred kinds,
  // and the recent rail is capped. Message reads enforce canister access.

  const latestByScope = new Map<string, { body: string; createdAtMs: number; sender: any; imageUrl: string | null }>();
  await Promise.all(
    Array.from(scopeIds).map(async (scopeId) => {
      try {
        // Newest-first read: the newest message is page[0]. (The old forward
        // read cursored on the sequence number, which the canister treats as
        // a different cursor, so it returned nothing and previews vanished.)
        // Each chat is read from its own club's group.
        const page: any = await readContentInScope(ctx, "messaging", kind === "team" ? { teamId: scopeId } : { clubId: scopeId },
          (scoped) => listLiveLatestMessagesPage(scoped, scopeId, null, 1));
        const message = page.messages?.[0];
        if (!message) return;
        const attachment = message.attachment?.[0] ?? null;
        latestByScope.set(scopeId, {
          body: (message.body ?? "").trim(),
          createdAtMs: Number(message.created_at_ms),
          sender: message.sender,
          imageUrl: attachment?.kind === "image" ? (attachment.url?.[0] ?? attachment.ref_id ?? null) : null,
        });
      } catch {
        // One unreadable chat must not blank every other preview.
      }
    }),
  );

  const senderIds = Array.from(new Set(
    Array.from(latestByScope.values()).map((entry) => entry.sender.toText()),
  ));
  // Missing sender names must not discard successfully fetched photos.
  const profiles = senderIds.length > 0 ? await listLiveProfilesByIds(ctx, senderIds).catch(() => []) : [];
  const nameByPrincipal: Record<string, string> = {};
  for (const profile of profiles as any[]) {
    const principalText = profile.account_id ?? profile.principal?.toText?.() ?? profile.id;
    if (principalText && profile.display_name) nameByPrincipal[principalText] = profile.display_name;
  }

  const latestMessages: Record<string, InboxPreview> = {};
  for (const [scopeId, entry] of latestByScope) {
    latestMessages[scopeId] = {
      text: entry.body,
      author: nameByPrincipal[entry.sender.toText()] ?? "",
      created_at: new Date(entry.createdAtMs).toISOString(),
      image_url: entry.imageUrl,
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
};

interface InboxDataClient {
  from: (table: string) => any;
  // PromiseLike: SupabaseClient.rpc returns a PostgREST builder (thenable),
  // not a native Promise.
  rpc: (functionName: string, parameters: Record<string, unknown>) => PromiseLike<any>;
}

export async function fetchMemberClubsWithMessages(
  client: InboxDataClient,
  userId: string,
  useIcpLab: boolean,
) {
  if (strictIcpActive()) {
    const ctx = await getIcpFeatureBackendContext();
    const roleGrants = await getLiveMyRoleGrants(ctx);
    // club_domain RoleGrant is { club, team, role, user } — candid opt fields
    // arrive as [] | [string].
    const clubIds = [...new Set(
      (roleGrants as any[]).map((grant) => grant.club?.[0] ?? grant.club_id?.[0] ?? grant.club_id).filter(Boolean),
    )] as string[];
    if (clubIds.length === 0) return { clubs: [] as InboxClub[], latestMessages: {} };
    const allClubs = (await readClubsInOwnGroups(ctx, clubIds)).values;
    const clubs: InboxClub[] = (allClubs as any[])
      .map((club) => ({
        id: club.id,
        name: club.name,
        logo_url: club.logo_url?.[0] ?? null,
        sport: null,
      }));
    const latestMessages = await fetchIcpLatestMessagesByScope(ctx, new Set(clubs.map((c) => c.id)));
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
) {
  if (strictIcpActive()) {
    const ctx = await getIcpFeatureBackendContext();
    const roleGrants = await getLiveMyRoleGrants(ctx);
    // club_domain RoleGrant is { club, team, role, user } — candid opt fields
    // arrive as [] | [string].
    const teamIds = [...new Set(
      (roleGrants as any[]).map((grant) => grant.team?.[0] ?? grant.team_id?.[0]).filter(Boolean),
    )] as string[];
    const clubIds = [...new Set(
      (roleGrants as any[]).map((grant) => grant.club?.[0] ?? grant.club_id?.[0] ?? grant.club_id).filter(Boolean),
    )] as string[];
    // Club admins take part in every team chat in their club (club_domain
    // teamChatParticipants), so list those teams even without a team grant.
    const adminClubIds = new Set(
      (roleGrants as any[])
        .filter((grant) => grant.role === "club_admin")
        .map((grant) => grant.club?.[0] ?? grant.club_id?.[0] ?? grant.club_id)
        .filter(Boolean) as string[],
    );
    if ((teamIds.length === 0 && adminClubIds.size === 0) || clubIds.length === 0) return { teams: [] as InboxTeam[], latestMessages: {} };
    const [allClubs, teamLists] = await Promise.all([
      readClubsInOwnGroups(ctx, clubIds).then(completeValues),
      settleAll(clubIds.map((clubId) => readMembershipInScope(ctx, { clubId }, (scoped) => listLiveMembershipTeams(scoped, clubId)))).then(completeValues),
    ]);
    const clubById = new Map((allClubs as any[]).map((club) => [club.id, club]));
    const teams: InboxTeam[] = [];
    for (const teamList of teamLists) {
      for (const team of teamList as any[]) {
        if (!teamIds.includes(team.id) && !adminClubIds.has(team.club_id)) continue;
        if (team.deleted_at_ms?.[0] !== undefined) continue;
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
    }
    const latestMessages = await fetchIcpLatestMessagesByScope(ctx, new Set(teams.map((t) => t.id)), "team");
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

/**
 * Secure-sign-in counterpart of the chat_groups read: club groups live on
 * messaging_domain. Also self-heals the default Coaches / Team Admins / Club
 * Committee chats for clubs the user administers (idempotent, once per session).
 */
async function fetchIcpChatGroupsWithMessages() {
  const ctx = await getIcpFeatureBackendContext();
  const roleGrants = (await getLiveMyRoleGrants(ctx)) as any[];
  const clubOf = (g: any) => g.club?.[0] ?? g.club_id?.[0] ?? g.club_id ?? null;
  const clubIds = [...new Set(roleGrants.map(clubOf).filter(Boolean))] as string[];
  if (clubIds.length === 0) return { groups: [] as any[], latestMessages: {} as Record<string, InboxPreview> };
  const liveClubs = completeValues(await readClubsInOwnGroups(ctx, clubIds)) as any[];
  const adminClubIds = new Set(roleGrants.filter((g) => g.role === "club_admin").map(clubOf));
  const { ensureLiveDefaultClubChats } = await import("@/live/defaultClubChats");
  const { listLiveGroupsByClub } = await import("@/live/features/messaging");
  await Promise.all(liveClubs.filter((c) => adminClubIds.has(c.id)).map(async (c) => {
    try {
      const failed = await readContentInScope(ctx, "messaging", { clubId: c.id }, (scoped) => ensureLiveDefaultClubChats(scoped, c.id));
      // Default Coaches/Team Admins/Committee top-up is background upkeep:
      // it retries next session and must not alarm admins whose chats work.
      if (failed.length) console.warn("[inbox] default club chat upkeep incomplete", { club: c.id, failed });
    } catch (err) {
      console.warn("[inbox] default club chat upkeep failed", { club: c.id, error: err instanceof Error ? err.message : String(err) });
    }
  }));
  const perClub = await Promise.all(liveClubs.map(async (club) => {
    // A failed directory refresh is not a setup failure or an empty club.
    // Reject the query so React Query retains its last successful inbox and
    // retries the authorized read instead of caching missing chats as success.
    const rows = await readContentInScope(ctx, "messaging", { clubId: club.id }, (scoped) => listLiveGroupsByClub(scoped, club.id));
    return rows
      // Canonical club conversations use the club ID, not group metadata;
      // they belong in the club row and cannot open through /groups/:id.
      .filter((g) => g.isMember && !g.teamId && g.kind === "group" && g.conversationId !== club.id)
      .map((g) => ({
        id: g.conversationId,
        name: g.name,
        description: g.description,
        avatar_url: g.avatar,
        club_id: club.id,
        team_id: null,
        mini_league_id: null,
        allowed_roles: [],
        created_at: new Date(Number(club.created_at_ms ?? 0)).toISOString(),
        deleted_at: null,
        teams: null,
        clubs: { name: club.name, logo_url: club.logo_url?.[0] ?? null, deleted_at: null, purged_at: null },
      }));
  }));
  const groups = uniqueGroupSummaries(perClub.flat());
  // Each chat's club is known here: record it so opening the chat (and its
  // polls/photos) goes straight to the right group without asking every group.
  await import("@/live/groupDispatch").then(({ clubDispatch }) =>
    clubDispatch.remember("conversation", groups.map((g) => [g.id, g.club_id] as const))).catch(() => undefined);
  const latestMessages: Record<string, InboxPreview> = {};
  await Promise.all(groups.map(async (group) => {
    try {
      const page: any = await readContentInScope(ctx, "messaging", { clubId: group.club_id }, (scoped) => listLiveLatestMessagesPage(scoped, group.id, null, 1));
      const m = page.messages?.[0];
      if (!m) return;
      const att = m.attachment?.[0] ?? null;
      latestMessages[group.id] = {
        text: (m.body ?? "").trim(),
        author_display_name: null,
        created_at: new Date(Number(m.created_at_ms)).toISOString(),
        image_url: att?.kind === "image" ? (att.url?.[0] ?? att.ref_id ?? null) : null,
      } as unknown as InboxPreview;
    } catch { /* one unreadable chat must not blank the rest */ }
  }));
  return { groups: hideEmptyDefaultCopies(groups, (id) => !!latestMessages[id]), latestMessages };
}

export async function fetchChatGroupsWithMessages(client: InboxDataClient, userId: string) {
  if (strictIcpActive()) return fetchIcpChatGroupsWithMessages();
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
export async function fetchIcpDirectConversations(userId: string, getPreviousConversations: () => any[] | undefined) {
  const requireCurrentSession = capturePrivateProfileSession();
  const ctx = await getIcpFeatureBackendContext();
  requireCurrentSession();
  const me = ctx.identity.getPrincipal().toText();
  if (me !== userId) throw new Error("DM inbox session changed");
  // Started now, awaited only by the name stage, so it overlaps DM discovery.
  const clubIdsPromise = (getLiveMyRoleGrants(ctx) as Promise<any[]>).then((roleGrants) => {
    const clubOf = (g: any) => g.club?.[0] ?? g.club_id?.[0] ?? g.club_id ?? null;
    return [...new Set(roleGrants.map(clubOf).filter(Boolean))] as string[];
  });
  clubIdsPromise.catch(() => undefined);
  const { readMyRecentLiveConversations, getLiveDirectConversation } = await import("@/live/features/messaging");
  const { withFeatureBackend } = await import("@/live/featureRouter");
  const { isAutomaticDevTarget } = await import("@/live/privateChat/automaticSetup");
  const { prepareRecentEncryptedInboxPreviews, encryptedInboxPreviewState } = await import("@/live/privateChat/latestInboxPreview");
  let recentPreviews: Promise<void> | undefined;
  const found = new Map<string, { clubId: string | null; other: string; sharedClubs: string[];
    activity?: { timestamp: number; count: number } }>();
  await withFeatureBackend("messaging", {
    supabase: async () => { throw new Error("Internet Identity session required"); },
    icp: async scoped => {
      requireCurrentSession();
      if (scoped.identity.getPrincipal().toText() !== me) throw new Error("DM inbox session changed");
      if (isAutomaticDevTarget(scoped.target)) {
        const { connectLiveMessagingDomain } = await import("@/live/domains");
        const { actor } = await connectLiveMessagingDomain(scoped.target, scoped.identity);
        const rows = await unwrapCandid(actor.read_my_vetkeys_dm_inbox(100), "Read encrypted DM inbox");
        requireCurrentSession();
        const activity: EncryptedInboxActivity[] = [];
        for (const row of rows) {
          const peer = row.peer.toText();
          if (peer === me) continue;
          const timestamp = Number(row.last_message_at_ms);
          const count = Number(row.message_count);
          found.set(row.conversation_id, { clubId: null, other: peer, sharedClubs: [],
            activity: { timestamp, count } });
          activity.push({ id: row.conversation_id, timestamp, count });
        }
        recentPreviews = prepareRecentEncryptedInboxPreviews(scoped, me, activity);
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
  const clubIds = await clubIdsPromise.catch(() => [] as string[]);
  // Which of my clubs each peer shares (drives the club filter and name unlock).
  const { fetchLiveMessagingCandidates } = await import("@/live/messagingCandidates");
  requireCurrentSession();
  await Promise.all(clubIds.map(async (clubId) => {
    try {
      const members = new Set((await fetchLiveMessagingCandidates(ctx, [clubId])).map((c) => c.id));
      for (const v of found.values()) if (members.has(v.other)) { v.sharedClubs.push(clubId); v.clubId ??= clubId; }
    } catch { /* one unreadable roster must not hide DMs */ }
  }));
  const { unlockClubScopedNames, unlockNamesThroughMyClubs } = await import("@/live/clubScopedNames");
  requireCurrentSession();
  const byClub = new Map<string, string[]>();
  for (const v of found.values()) if (v.clubId) byClub.set(v.clubId, [...(byClub.get(v.clubId) ?? []), v.other]);
  await Promise.all([...byClub].map(async ([clubId, ids]) => {
    try { (await unlockClubScopedNames(ctx, clubId, ids)).forEach((n, id) => names.set(id, n)); } catch { /* fallback below */ }
  }));
  const missing = [...new Set([...found.values()].map((v) => v.other).filter((id) => !names.has(id)))];
  if (missing.length) {
    requireCurrentSession();
    try { (await unlockNamesThroughMyClubs(ctx, missing)).forEach((n, id) => names.set(id, n)); } catch { /* keep previous */ }
  }
  await recentPreviews;
  requireCurrentSession();
  const result = [...found].map(([id, v]) => {
    const last = v.activity
      ? encryptedInboxPreviewState(undefined, v.activity.timestamp, v.activity.count)
      : null;
    const support = !v.sharedClubs.length && isRememberedSupportPeer(me, v.other);
    const name = support ? "Ignite Support" : names.get(v.other) ?? previousNames.get(v.other)?.display_name ?? null;
    return {
      id,
      participant_1: me,
      participant_2: v.other,
      club_id: v.clubId,
      shared_club_ids: v.sharedClubs,
      created_at: last?.created_at ?? new Date(0).toISOString(),
      updated_at: new Date(v.activity?.timestamp ?? 0).toISOString(),
      created_by: null,
      other_user: { id: v.other, display_name: name, avatar_url: previousNames.get(v.other)?.avatar_url ?? null },
      last_message: last,
    };
  });
  return result.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

/** The full Messages page loads previews beyond the sign-in/desktop slice. */
export async function prepareOlderEncryptedInboxPreviews(
  userId: string, conversations: readonly { id: string; last_message?: {
    created_at: string; encrypted_message_count?: number;
  } | null }[], isCurrent: () => boolean,
): Promise<void> {
  const requireCurrentSession = capturePrivateProfileSession();
  const { latestEncryptedInboxPreview, RECENT_ENCRYPTED_DM_PREVIEWS } = await import("@/live/privateChat/latestInboxPreview");
  const older = conversations.flatMap(row => {
    const last = row.last_message;
    return last?.encrypted_message_count
      ? [{ id: row.id, timestamp: Date.parse(last.created_at), count: last.encrypted_message_count }]
      : [];
  }).slice(RECENT_ENCRYPTED_DM_PREVIEWS);
  if (!older.length || !isCurrent()) return;
  const { withFeatureBackend } = await import("@/live/featureRouter");
  const { isAutomaticDevTarget } = await import("@/live/privateChat/automaticSetup");
  requireCurrentSession();
  if (!isCurrent()) return;
  await withFeatureBackend("messaging", {
    supabase: async () => { /* Only the authenticated ICP route has these previews. */ },
    icp: async scoped => {
      if (!isAutomaticDevTarget(scoped.target) || scoped.identity.getPrincipal().toText() !== userId) return;
      for (let offset = 0; offset < older.length && isCurrent(); offset += 4) {
        requireCurrentSession();
        await Promise.allSettled(older.slice(offset, offset + 4).map(row =>
          latestEncryptedInboxPreview(scoped, userId, row.id, row.timestamp, row.count)));
      }
    },
  }, { shared: "person" });
}

export async function fetchDirectMessageConversations({
  client,
  userId,
  cachedData,
  getPreviousConversations,
}: {
  client: InboxDataClient;
  userId: string;
  cachedData: ReturnType<typeof getCachedMessagesPageData>;
  getPreviousConversations: () => any[] | undefined;
}) {
  if (strictIcpActive()) return fetchIcpDirectConversations(userId, getPreviousConversations);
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
