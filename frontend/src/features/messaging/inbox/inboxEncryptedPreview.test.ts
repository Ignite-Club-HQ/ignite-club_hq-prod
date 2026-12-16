import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ latest: vi.fn(), recent: vi.fn(), inbox: vi.fn(), roles: vi.fn(), candidates: vi.fn(), names: vi.fn() }));
vi.mock("@/lab/fixtureDataLayer", () => ({}));
vi.mock("@/lib/profileCache", () => ({}));
vi.mock("@/live/internetIdentityAuth", () => ({ getCurrentInternetIdentity: async () => ({ getPrincipal: () => ({ toText: () => "me" }) }) }));
vi.mock("@/live/membershipRouting", () => ({
  readMembershipInScope: async (ctx: unknown, _scope: unknown, read: (ctx: unknown) => unknown) => read(ctx),
}));
vi.mock("@/live/targetRegistry", () => ({ getActiveIcpTarget: () => ({ canisterIds: {} }) }));
vi.mock("@/live/features/identityAccessClient", () => ({ listLiveProfilesByIds: vi.fn() }));
vi.mock("@/live/features/membership", () => ({ getLiveMyRoleGrants: f.roles, listLiveMembershipTeams: vi.fn() }));
vi.mock("@/live/features/messaging", () => ({ readLiveInboxMessagePreview: f.latest, readMyRecentLiveConversations: f.recent,
  getLiveDirectConversation: vi.fn() }));
vi.mock("@/live/featureRouter", () => ({ withFeatureBackend: (_feature: string, handlers: { icp: (ctx: unknown) => unknown }) =>
  handlers.icp({ target: { canisterIds: {} }, identity: { getPrincipal: () => ({ toText: () => "me" }) } }) }));
vi.mock("@/live/messagingCandidates", () => ({ readLiveMessagingRosterIds: f.candidates }));
vi.mock("@/live/clubScopedNames", () => ({ unlockClubScopedNames: f.names, unlockNamesThroughMyClubs: async () => new Map([["peer", "Paul"]]) }));
vi.mock("@/live/privateChat/automaticSetup", () => ({ isNativeDmTarget: () => true }));
vi.mock("@/live/domains", () => ({ connectLiveMessagingDomain: async () => ({ actor: { read_my_vetkeys_dm_inbox: f.inbox } }) }));
import { fetchIcpDirectConversations } from "./inboxPreviewSources";
import { filterInboxDirectMessages } from "./inboxFilterPolicy";
import { buildDirectMessageInboxConversation } from "./inboxConversationBuilders";
import { withDecryptedInboxPreviews } from "./decryptedInboxPreviews";
import { retirePrivateProfileSession } from "@/live/privateProfileSession";
import { clearEncryptedPreviews } from "@/live/privateChat/encryptedPreviewMemory";

describe("confirmed encrypted DM inbox rows", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    retirePrivateProfileSession();
    clearEncryptedPreviews();
    f.roles.mockResolvedValue([]);
    f.candidates.mockResolvedValue(new Set(["peer"]));
    f.names.mockResolvedValue(new Map([["peer", "Paul"]]));
    f.inbox.mockResolvedValue({ Ok: [{ conversation_id: "dm", peer: { toText: () => "peer" }, last_message_at_ms: 2_000n, message_count: 1n }] });
  });

  it("loads every authorized saved row without reading or decrypting message bodies", async () => {
    f.inbox.mockResolvedValue({ Ok: Array.from({ length: 10 }, (_, index) => ({
      conversation_id: `dm-${index}`, peer: { toText: () => "peer" }, last_message_at_ms: BigInt(2_000 - index), message_count: 1n,
    })) });
    const rows = await fetchIcpDirectConversations("me", () => []);
    expect(rows).toHaveLength(10);
    expect(rows[0]).toMatchObject({ id: "dm-0", updated_at: new Date(2_000).toISOString(),
      other_user: { id: "peer" }, last_message: { text: "", author_id: null, encrypted_message_count: 1 } });
    expect(filterInboxDirectMessages({ conversations: rows, query: "", drafts: {}, isSupportUser: () => false })).toEqual(rows);
    expect(f.inbox).toHaveBeenCalledOnce();
    expect(f.recent).not.toHaveBeenCalled();
    expect(f.latest).not.toHaveBeenCalled();
  });

  it("starts shared-club roster reads before the encrypted DM directory responds", async () => {
    f.roles.mockResolvedValue([{ club: ["club-1"] }]);
    let finishInbox: ((value: unknown) => void) | undefined;
    f.inbox.mockImplementation(() => new Promise(resolve => { finishInbox = resolve; }));
    const pending = fetchIcpDirectConversations("me", () => []);
    await vi.waitFor(() => expect(f.candidates).toHaveBeenCalledOnce());
    expect(f.inbox).toHaveBeenCalledOnce();
    finishInbox?.({ Ok: [{ conversation_id: "dm", peer: { toText: () => "peer" }, last_message_at_ms: 2_000n, message_count: 1n }] });
    const rows = await pending;
    expect(rows[0]).toMatchObject({ id: "dm", club_id: "club-1", shared_club_ids: ["club-1"], other_user: { display_name: "Paul" } });
    expect(f.latest).not.toHaveBeenCalled();
  });

  it("starts a confirmed peer’s name read before a slower club roster finishes", async () => {
    f.roles.mockResolvedValue([{ club: ["first"] }, { club: ["slow"] }]);
    let finishSlow!: (value: Set<string>) => void;
    f.candidates.mockImplementation(async (_ctx, club) => club === "first"
      ? new Set(["peer", "another-club-member"])
      : new Promise<Set<string>>(resolve => { finishSlow = resolve; }));
    const completed = vi.fn();
    const pending = fetchIcpDirectConversations("me", () => []).then(completed);
    try {
      await vi.waitFor(() => expect(f.names).toHaveBeenCalledExactlyOnceWith(expect.anything(), "first", ["peer"]));
      expect(completed).not.toHaveBeenCalled();
    } finally {
      finishSlow?.(new Set(["peer"]));
      await pending;
    }
    expect(completed).toHaveBeenCalledWith([expect.objectContaining({
      shared_club_ids: ["first", "slow"], other_user: expect.objectContaining({ display_name: "Paul" }),
    })]);
  });

  it("renders known text as soon as it is available while retaining the server inbox activity", async () => {
    const [conversation] = await fetchIcpDirectConversations("me", () => []);
    const row = buildDirectMessageInboxConversation({ conversation, currentUserId: "me", unreadCount: 1, isSupport: false });
    const [rendered] = withDecryptedInboxPreviews([row],
      new Map([["dm", { text: "Earlier reply", sentAtMs: 1_000, authorId: "peer" }]]), "me");
    expect(rendered).toMatchObject({ lastActivity: row.lastActivity, lastMessage: { text: "Earlier reply", author: "Paul" } });
    expect(row.lastMessage?.text).toBe("");
  });

  it("keeps a confirmed personal DM visible with an active club filter and no roster match", async () => {
    const rows = await fetchIcpDirectConversations("me", () => []);
    expect(rows[0].shared_club_ids).toEqual([]);
    const visible = filterInboxDirectMessages({ conversations: rows, query: "", drafts: {},
      effectiveClubId: "selected-club", usersInClub: new Set(), isSupportUser: () => false });
    expect(visible).toEqual(rows);
  });

  it("loads only selected-club DM peers without waiting for unrelated rosters", async () => {
    f.roles.mockResolvedValue([{ club: ["selected"] }, { club: ["unrelated"] }]);
    f.candidates.mockImplementation(async (_ctx, club) => club === "selected" ? new Set(["peer"]) : new Promise(() => {}));
    f.inbox.mockResolvedValue({ Ok: [
      { conversation_id: "dm-1", peer: { toText: () => "peer" }, last_message_at_ms: 2_000n, message_count: 1n },
      { conversation_id: "dm-2", peer: { toText: () => "outside-peer" }, last_message_at_ms: 1_000n, message_count: 1n },
    ] });
    const rows = await fetchIcpDirectConversations("me", () => [], "selected");
    expect(rows.map(row => row.id)).toEqual(["dm-1"]);
    expect(f.candidates).toHaveBeenCalledExactlyOnceWith(expect.anything(), "selected", true);
    expect(f.names).toHaveBeenCalledExactlyOnceWith(expect.anything(), "selected", ["peer"]);
  });

  it("uses confirmed activity to restore a hidden thread before any new preview is ready", async () => {
    const rows = await fetchIcpDirectConversations("me", () => []);
    expect(rows[0].last_message).toMatchObject({ text: "", created_at: new Date(2_000).toISOString(), encrypted_preview_loading: true });
    expect(filterInboxDirectMessages({ conversations: rows, query: "", drafts: {},
      hiddenMap: new Map([["dm", new Date(1_500).toISOString()]]), isSupportUser: () => false })).toEqual(rows);
  });

  it("treats an unavailable authorized inbox as a failed refresh", async () => {
    f.inbox.mockResolvedValue({ Err: "DM inbox unavailable" });
    await expect(fetchIcpDirectConversations("me", () => [])).rejects.toThrow("DM inbox unavailable");
  });

  it("drops an inbox response that arrives after logout", async () => {
    f.inbox.mockImplementation(async () => {
      retirePrivateProfileSession();
      return { Ok: [] };
    });
    await expect(fetchIcpDirectConversations("me", () => [])).rejects.toThrow("Private profile session retired");
  });
});

describe("progressive DM directories", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    retirePrivateProfileSession();
    clearEncryptedPreviews();
    f.roles.mockResolvedValue([{ club: ["selected"] }]);
    f.inbox.mockResolvedValue({ Ok: [
      { conversation_id: "dm", peer: { toText: () => "peer" }, last_message_at_ms: 2000n, message_count: 1n },
      { conversation_id: "outside", peer: { toText: () => "outsider" }, last_message_at_ms: 1000n, message_count: 1n },
    ] });
  });
  it("publishes authorised personal DMs before roster or name resolution", async () => {
    let finishRoster!: (members: Set<string>) => void;
    f.candidates.mockReturnValue(new Promise(resolve => { finishRoster = resolve; }));
    f.names.mockResolvedValue(new Map([["peer", "Paul"]]));
    const publish = vi.fn();
    const result = fetchIcpDirectConversations("me", () => [], undefined, publish);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    expect(publish.mock.calls[0][0].map((row: any) => row.id)).toEqual(["dm", "outside"]);
    expect(f.names).not.toHaveBeenCalled();
    finishRoster(new Set(["peer"]));
    expect((await result)[0].other_user.display_name).toBe("Paul");
  });
  it("waits for the selected-club roster before publishing only that club's DMs", async () => {
    let finishRoster!: (members: Set<string>) => void;
    let finishNames!: (names: Map<string, string>) => void;
    f.candidates.mockReturnValue(new Promise(resolve => { finishRoster = resolve; }));
    f.names.mockImplementation(() => new Promise(resolve => { finishNames = resolve; }));
    const publish = vi.fn();
    const result = fetchIcpDirectConversations("me", () => [], "selected", publish);
    await vi.waitFor(() => expect(f.candidates).toHaveBeenCalledOnce());
    expect(publish).not.toHaveBeenCalled();
    finishRoster(new Set(["peer"]));
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    expect(publish.mock.calls[0][0].map((row: any) => row.id)).toEqual(["dm"]);
    finishNames(new Map([["peer", "Paul"]]));
    expect((await result)[0].other_user.display_name).toBe("Paul");
  });
});
