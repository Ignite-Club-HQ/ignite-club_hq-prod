import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ latest: vi.fn(), recent: vi.fn(), inbox: vi.fn(), warm: vi.fn(), roles: vi.fn(), candidates: vi.fn(), names: vi.fn() }));
vi.mock("@/lab/fixtureDataLayer", () => ({}));
vi.mock("@/lib/profileCache", () => ({}));
vi.mock("@/live/internetIdentityAuth", () => ({ getCurrentInternetIdentity: async () => ({ getPrincipal: () => ({ toText: () => "me" }) }) }));
vi.mock("@/live/targetRegistry", () => ({ getActiveIcpTarget: () => ({ canisterIds: {} }) }));
vi.mock("@/live/features/identityAccessClient", () => ({ listLiveProfilesByIds: vi.fn() }));
vi.mock("@/live/features/membership", () => ({ getLiveMyRoleGrants: f.roles, listLiveMembershipTeams: vi.fn() }));
vi.mock("@/live/features/messaging", () => ({ readLiveInboxMessagePreview: f.latest, readMyRecentLiveConversations: f.recent,
  getLiveDirectConversation: vi.fn() }));
vi.mock("@/live/featureRouter", () => ({ withFeatureBackend: (_feature: string, handlers: { icp: (ctx: unknown) => unknown }) =>
  handlers.icp({ target: { canisterIds: {} }, identity: { getPrincipal: () => ({ toText: () => "me" }) } }) }));
vi.mock("@/live/messagingCandidates", () => ({ fetchLiveMessagingCandidates: f.candidates }));
vi.mock("@/live/clubScopedNames", () => ({ unlockClubScopedNames: f.names, unlockNamesThroughMyClubs: async () => new Map([["peer", "Paul"]]) }));
vi.mock("@/live/privateChat/automaticSetup", () => ({ isNativeDmTarget: () => true, warmRecentEncryptedDms: f.warm }));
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
    clearEncryptedPreviews();
    f.roles.mockResolvedValue([]);
    f.candidates.mockResolvedValue([{ id: "peer" }]);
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
    expect(f.warm).not.toHaveBeenCalled();
  });

  it("lets the Messages inbox warm verified rows without awaiting the content", async () => {
    f.warm.mockReturnValue(new Promise(() => undefined));
    const rows = await fetchIcpDirectConversations("me", () => [], true);
    expect(rows).toHaveLength(1);
    expect(f.warm).toHaveBeenCalledWith("me", expect.stringContaining("me"), expect.arrayContaining([
      expect.objectContaining({ conversation_id: "dm", message_count: 1n }),
    ]));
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
    await expect(fetchIcpDirectConversations("me", () => [], true)).rejects.toThrow("Private profile session retired");
    expect(f.warm).not.toHaveBeenCalled();
  });
});
