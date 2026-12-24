import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
  identity: { getPrincipal: () => ({ toText: () => "paul" }) },
  roles: vi.fn(), teams: vi.fn(), clubs: vi.fn(), list: vi.fn(), groupInbox: vi.fn(), upkeep: vi.fn(), latest: vi.fn(), previewBatch: vi.fn(), remember: vi.fn(), icp: true,
}));
vi.mock("@/lab/fixtureDataLayer", () => ({}));
vi.mock("@/lib/messagesPageCache", () => ({ cacheMessagesPageData: vi.fn(), getCachedMessagesPageData: vi.fn() }));
vi.mock("@/lib/profileCache", () => ({}));
vi.mock("@/live/authBackendMode", () => ({ resolveAuthBackend: () => "icp" }));
vi.mock("@/live/strictIcpTransport", () => ({ strictIcpActive: () => mocks.icp }));
vi.mock("@/live/internetIdentityAuth", () => ({ getCurrentInternetIdentity: async () => mocks.identity }));
vi.mock("@/live/targetRegistry", () => ({ getActiveIcpTarget: () => ({ host: "https://icp-api.io", canisterIds: {} }) }));
vi.mock("@/live/features/identityAccessClient", () => ({ listLiveProfilesByIds: vi.fn() }));
vi.mock("@/live/features/membership", () => ({ getLiveMyRoleGrants: mocks.roles, listLiveMembershipTeams: mocks.teams }));
vi.mock("@/live/features/messaging", () => ({ listLiveGroupsByClub: mocks.list, readLiveGroupInbox: mocks.groupInbox, readLiveInboxMessagePreviews: async (ctx: unknown, ids: string[]) => {
  mocks.previewBatch(ids);
  return new Map(
    (await Promise.all(ids.map(async id => [id, await Promise.resolve().then(() => mocks.latest(ctx, id)).catch(() => null)] as const)))
      .filter(([, preview]) => preview),
  );
} }));
vi.mock("@/live/crossGroupClubs", () => ({ readClubsInOwnGroups: mocks.clubs, settleAll: vi.fn() }));
vi.mock("@/live/contentRouting", () => ({ readContentInScope: async (ctx: unknown, _feature: unknown, _scope: unknown, read: (ctx: unknown) => unknown) => read(ctx) }));
vi.mock("@/live/membershipRouting", () => ({ readMembershipInScope: vi.fn() }));
vi.mock("./inboxPreviewHydration", () => ({}));
vi.mock("@/live/defaultClubChats", () => ({ ensureLiveDefaultClubChats: mocks.upkeep }));
vi.mock("@/live/groupDispatch", () => ({ clubDispatch: { remember: mocks.remember } }));

import { fetchChatGroupsWithMessages, fetchMemberClubsWithMessages, fetchTeamsWithMessages } from "./inboxPreviewSources";
import { settleAll } from "@/live/crossGroupClubs";
import { readMembershipInScope } from "@/live/membershipRouting";
const client = { from: vi.fn(), rpc: vi.fn() };
const chat = { conversationId: "chat-1", name: "U10 friends", isMember: true, teamId: null, kind: "group" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.icp = true;
  mocks.roles.mockResolvedValue([{ role: "club_admin", club: ["riverdogs"] }]);
  mocks.clubs.mockResolvedValue({ values: [{ id: "riverdogs", name: "Riverdogs" }] });
  mocks.list.mockResolvedValue([chat]);
  mocks.groupInbox.mockResolvedValue(null);
  mocks.upkeep.mockResolvedValue([]);
  mocks.latest.mockResolvedValue(null);
});

describe("ICP inbox directory refresh", () => {
  it("reveals authorized rooms before repairing staff memberships and refreshes when a room is added", async () => {
    const repairs: Array<() => void> = [];
    const refresh = vi.fn();
    mocks.groupInbox.mockImplementation(async (_ctx, _id, repair) =>
      repair ? [{ row: chat }, { row: { ...chat, conversationId: "new-staff-room" } }] : [{ row: chat }]);
    const result = await fetchChatGroupsWithMessages(client, "paul", (kind, work) => {
      if (kind === "group_membership_repair") repairs.push(work);
    }, undefined, refresh);
    expect(result.groups.map(row => row.id)).toEqual(["chat-1"]);
    expect(mocks.groupInbox).toHaveBeenCalledExactlyOnceWith(expect.anything(), "riverdogs", false);
    expect(repairs).toHaveLength(1);
    repairs[0]();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });

  it("shares club profiles between directory reads and waits for the latest messages", async () => {
    let finishPreview: (message: null) => void = () => {};
    const slowPreview = new Promise<null>(resolve => { finishPreview = resolve; });
    mocks.latest.mockReturnValue(slowPreview);
    const complete = vi.fn();
    const inbox = Promise.all([
      fetchMemberClubsWithMessages(client, "paul", true),
      fetchChatGroupsWithMessages(client, "paul"),
    ]).then(complete);
    try {
      await vi.waitFor(() => expect(mocks.latest).toHaveBeenCalledTimes(2));
      expect(mocks.clubs).toHaveBeenCalledOnce();
      expect(complete).not.toHaveBeenCalled();
    } finally {
      finishPreview(null);
      await inbox;
    }
    expect(complete).toHaveBeenCalledOnce();
  });

  it("starts club and group previews while club cards are still loading and reveals together", async () => {
    let finishClubs: (value: { values: { id: string; name: string }[] }) => void = () => {};
    mocks.clubs.mockReturnValue(new Promise(resolve => { finishClubs = resolve; }));
    const complete = vi.fn();
    const inbox = Promise.all([
      fetchMemberClubsWithMessages(client, "paul", true),
      fetchChatGroupsWithMessages(client, "paul"),
    ]).then(complete);
    try {
      await vi.waitFor(() => expect(mocks.latest.mock.calls.map(call => call[1]).sort()).toEqual(["chat-1", "riverdogs"]));
      expect(complete).not.toHaveBeenCalled();
    } finally {
      finishClubs({ values: [{ id: "riverdogs", name: "Riverdogs" }] });
      await inbox;
    }
    expect(complete).toHaveBeenCalledOnce();
  });

  it("publishes a ready club with its real name and preview while another club is still loading", async () => {
    mocks.roles.mockResolvedValue([{ role: "player", club: ["riverdogs"] }, { role: "player", club: ["slow"] }]);
    let finishSlow!: (rows: unknown[]) => void;
    mocks.groupInbox.mockImplementation(async (_ctx, clubId) => clubId === "slow"
      ? new Promise(resolve => { finishSlow = resolve; }) : null);
    mocks.clubs.mockResolvedValue({ values: [{ id: "riverdogs", name: "Riverdogs" }, { id: "slow", name: "Slow club" }] });
    mocks.latest.mockResolvedValue({
      message: { body: "See you at training", created_at_ms: 1000n, attachment: [] },
    });
    const completed = vi.fn();
    const publish = vi.fn();
    const pending = fetchChatGroupsWithMessages(client, "paul", undefined, undefined, undefined, publish).then(completed);
    try {
      await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(expect.objectContaining({
        groups: [expect.objectContaining({ id: "chat-1", name: "U10 friends", club_id: "riverdogs" })],
        latestMessages: { "chat-1": expect.objectContaining({ text: "See you at training" }) },
      })));
      expect(completed).not.toHaveBeenCalled();
    } finally {
      finishSlow?.([]);
      await pending;
    }
    expect(completed).toHaveBeenCalledWith(expect.objectContaining({
      groups: [expect.objectContaining({ id: "chat-1", club_id: "riverdogs" })],
    }));
  });

  it("uses bundled group previews without another directory or message request", async () => {
    mocks.groupInbox.mockResolvedValue([{
      row: chat,
      preview: { message: { body: "Practice is on", created_at_ms: 1000n, attachment: [] } },
    }]);
    const result = await fetchChatGroupsWithMessages(client, "paul");
    expect(result.groups.map(group => group.id)).toEqual(["chat-1"]);
    expect(result.latestMessages["chat-1"].text).toBe("Practice is on");
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.latest).not.toHaveBeenCalled();
  });

  it("excludes the canonical club conversation from group links without hiding real same-name groups", async () => {
    mocks.list.mockResolvedValue([
      { ...chat, conversationId: "riverdogs", clubId: "riverdogs", name: "Club chat" },
      { ...chat, conversationId: "private-chat", clubId: "riverdogs", name: "Club chat" },
      chat,
    ]);
    const result = await fetchChatGroupsWithMessages(client, "paul");
    expect(result.groups.map(g => g.id)).toEqual(["private-chat", "chat-1"]);
    expect(mocks.latest.mock.calls.map(call => call[1])).toEqual(["private-chat", "chat-1"]);
    await vi.waitFor(() => expect(mocks.remember).toHaveBeenCalledWith("conversation", [["private-chat", "riverdogs"], ["chat-1", "riverdogs"]]));
  });

  it("retains the last successful chats when a refresh fails and replaces them on a successful retry", async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const options = { queryKey: ["my-chat-groups-with-messages", "paul"], queryFn: () => fetchChatGroupsWithMessages(client, "paul"), staleTime: 0 };
    try {
      const first = await queries.fetchQuery(options);
      expect(first.groups.map(g => g.id)).toEqual(["chat-1"]);
      mocks.list.mockRejectedValueOnce(new Error("profile revision changed"));
      await expect(queries.fetchQuery(options)).rejects.toThrow("profile revision changed");
      expect(queries.getQueryData(options.queryKey)).toBe(first);
      expect(queries.getQueryState(options.queryKey)?.status).toBe("error");
      mocks.list.mockResolvedValue([{ ...chat, conversationId: "chat-2" }]);
      expect((await queries.fetchQuery(options)).groups.map(g => g.id)).toEqual(["chat-2"]);
    } finally { queries.clear(); }
  });

  it("does not fail working chat reads when optional default-chat upkeep fails", async () => {
    mocks.upkeep.mockRejectedValueOnce(new Error("upkeep unavailable"));
    const result = await fetchChatGroupsWithMessages(client, "paul");
    expect(result.groups.map(g => g.id)).toEqual(["chat-1"]);
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });

  it("loads existing groups while optional default-chat upkeep is still pending", async () => {
    let finishUpkeep: ((value: string[]) => void) | undefined;
    mocks.upkeep.mockImplementation(() => new Promise<string[]>(resolve => { finishUpkeep = resolve; }));
    try {
      const result = await fetchChatGroupsWithMessages(client, "paul");
      expect(result.groups.map(g => g.id)).toEqual(["chat-1"]);
      await vi.waitFor(() => expect(mocks.upkeep).toHaveBeenCalledOnce());
      expect(mocks.list).toHaveBeenCalledOnce();
      expect(client.from).not.toHaveBeenCalled();
    } finally { finishUpkeep?.([]); }
  });

  it("rejects failed member reads too, without falling back to Supabase", async () => {
    mocks.roles.mockResolvedValue([{ role: "player", club: ["riverdogs"] }]);
    mocks.list.mockRejectedValueOnce(new Error("access forbidden"));
    await expect(fetchChatGroupsWithMessages(client, "paul")).rejects.toThrow("access forbidden");
    expect(client.from).not.toHaveBeenCalled();
    expect(mocks.upkeep).not.toHaveBeenCalled();
  });

  it("honours a successful empty directory instead of restoring deleted groups", async () => {
    mocks.list.mockResolvedValue([]);
    expect((await fetchChatGroupsWithMessages(client, "paul")).groups).toEqual([]);
  });
});
describe("ICP inbox team chats", () => {
  const teams = [
    { id: "u10", name: "U10", club_id: "riverdogs", deleted_at_ms: [], logo_url: [] },
    { id: "u12", name: "U12", club_id: "riverdogs", deleted_at_ms: [], logo_url: [] },
  ];
  beforeEach(() => {
    vi.mocked(settleAll).mockImplementation(async (ps: any[]) => ({ values: await Promise.all(ps) }) as any);
    vi.mocked(readMembershipInScope).mockResolvedValue(teams as any);
  });
  it("leaves the team inbox empty for a club admin without team grants", async () => {
    const result = await fetchTeamsWithMessages(client as any, "paul", false);
    expect(result.teams).toEqual([]);
    expect(readMembershipInScope).not.toHaveBeenCalled();
  });
  it("starts authorized previews while team records load without showing deleted teams", async () => {
    mocks.roles.mockResolvedValue([{ role: "player", club: ["riverdogs"], team: ["u12"] }]);
    let finish!: (rows: unknown[]) => void;
    vi.mocked(readMembershipInScope).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const completed = vi.fn();
    const ready = fetchTeamsWithMessages(client, "paul", false).then(completed);
    try {
      await vi.waitFor(() => expect(mocks.latest).toHaveBeenCalledWith(expect.anything(), "u12"));
      expect(completed).not.toHaveBeenCalled();
    } finally {
      finish([{ ...teams[1], deleted_at_ms: [1n] }]);
      await ready;
    }
    expect(completed).toHaveBeenCalledWith({ teams: [], latestMessages: {} });
  });

  it("loads the selected club and keeps an unrelated club's stalled backend off the reveal path", async () => {
    mocks.roles.mockResolvedValue([
      { role: "player", club: ["riverdogs"], team: ["u12"] },
      { role: "player", club: ["slow-club"], team: ["slow-team"] },
    ]);
    mocks.teams.mockResolvedValue(teams);
    vi.mocked(readMembershipInScope).mockImplementation(async (ctx, scope, read) => {
      if (!("clubId" in scope) || scope.clubId !== "riverdogs") throw new Error("Unrelated club must not be requested");
      return read(ctx);
    });
    mocks.groupInbox.mockImplementation(async (_ctx, clubId) => clubId === "riverdogs" ? [{ row: chat }] : new Promise(() => {}));
    const [club, team, group] = await Promise.all([
      fetchMemberClubsWithMessages(client, "paul", true, undefined, "riverdogs"),
      fetchTeamsWithMessages(client, "paul", true, undefined, "riverdogs"),
      fetchChatGroupsWithMessages(client, "paul", undefined, "riverdogs"),
    ]);
    expect(club.clubs.map(row => row.id)).toEqual(["riverdogs"]);
    expect(team.teams.map(row => row.id)).toEqual(["u12"]);
    expect(group.groups.map(row => row.id)).toEqual(["chat-1"]);
    expect(mocks.clubs).toHaveBeenCalledExactlyOnceWith(expect.anything(), ["riverdogs"]);
    expect(mocks.groupInbox).toHaveBeenCalledExactlyOnceWith(expect.anything(), "riverdogs", false);
    expect(mocks.latest.mock.calls.map(([, id]) => id).sort()).toEqual(["riverdogs", "u12"]);
    expect(mocks.roles).toHaveBeenCalledOnce();
    expect(mocks.previewBatch).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining(["riverdogs", "u12"]));
  });

  it("lists only assigned teams for an ordinary member", async () => {
    mocks.roles.mockResolvedValue([{ role: "player", club: ["riverdogs"], team: ["u12"] }]);
    const result = await fetchTeamsWithMessages(client as any, "paul", false);
    expect(result.teams.map(t => t.id)).toEqual(["u12"]);
  });
  it.each([
    ["club_admin", []], ["club_admin", ["u12"]], ["member", []], ["team_admin", ["u12"]],
    ["coach", ["u12"]], ["parent", []], ["parent", ["u12"]],
  ])("matches the email inbox for %s with team grants %j", async (role, team) => {
    mocks.roles.mockResolvedValue([{ role, club: ["riverdogs"], team }]);
    const icp = await fetchTeamsWithMessages(client, "paul", false);
    const icpClubs = await fetchMemberClubsWithMessages(client, "paul", false);
    expect(client.from).not.toHaveBeenCalled();
    mocks.icp = false;
    client.from.mockImplementation(table => {
      const select = vi.fn();
      if (table === "user_roles") select.mockReturnValue({
        eq: () => ({ not: async (column: string) => ({ data: column === "club_id"
          ? [{ club_id: "riverdogs" }] : team.map(team_id => ({ team_id })) }) }),
      });
      else if (table === "teams") select.mockReturnValue({
        in: (_column: string, ids: string[]) => ({
          is: async () => ({ data: teams.filter(row => ids.includes(row.id)) }),
        }),
      });
      else if (table === "clubs") select.mockReturnValue({
        in: (_column: string, ids: string[]) => ({
          is: () => ({ neq: async () => ({ data: ids.map(id => ({ id, name: "Riverdogs" })) }) }),
        }),
      });
      else throw new Error(`Unexpected email table ${table}`);
      return { select };
    });
    client.rpc.mockResolvedValue({ data: [], error: null });
    const email = await fetchTeamsWithMessages(client, "email-user", false);
    const emailClubs = await fetchMemberClubsWithMessages(client, "email-user", false);
    expect(icp.teams.map(row => row.id)).toEqual(team);
    expect(email.teams.map(row => row.id)).toEqual(team);
    expect(icpClubs.clubs.map(row => row.id)).toEqual(["riverdogs"]);
    expect(emailClubs.clubs.map(row => row.id)).toEqual(["riverdogs"]);
  });
});
