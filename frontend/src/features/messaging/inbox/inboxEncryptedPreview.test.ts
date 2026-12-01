import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ latest: vi.fn(), recent: vi.fn(), inbox: vi.fn(), preview: vi.fn() }));
vi.mock("@/lab/fixtureDataLayer", () => ({}));
vi.mock("@/lib/profileCache", () => ({}));
vi.mock("@/live/internetIdentityAuth", () => ({ getCurrentInternetIdentity: async () => ({ getPrincipal: () => ({ toText: () => "me" }) }) }));
vi.mock("@/live/targetRegistry", () => ({ getActiveIcpTarget: () => ({ canisterIds: {} }) }));
vi.mock("@/live/features/identityAccessClient", () => ({ listLiveProfilesByIds: vi.fn() }));
vi.mock("@/live/features/membership", () => ({ getLiveMyRoleGrants: async () => [], listLiveMembershipTeams: vi.fn() }));
vi.mock("@/live/features/messaging", () => ({ listLiveLatestMessagesPage: f.latest, readMyRecentLiveConversations: f.recent,
  getLiveDirectConversation: vi.fn() }));
vi.mock("@/live/featureRouter", () => ({ withFeatureBackend: (_feature: string, handlers: { icp: (ctx: unknown) => unknown }) =>
  handlers.icp({ target: { canisterIds: {} }, identity: { getPrincipal: () => ({ toText: () => "me" }) } }) }));
vi.mock("@/live/messagingCandidates", () => ({ fetchLiveMessagingCandidates: vi.fn() }));
vi.mock("@/live/clubScopedNames", () => ({ unlockClubScopedNames: vi.fn(), unlockNamesThroughMyClubs: async () => new Map([["peer", "Paul"]]) }));
vi.mock("@/live/privateChat/automaticSetup", () => ({ isAutomaticDevTarget: () => true, readEncryptedDmPreview: f.preview }));
vi.mock("@/live/domains", () => ({ connectLiveMessagingDomain: async () => ({ actor: { read_my_vetkeys_dm_inbox: f.inbox } }) }));
import { fetchIcpDirectConversations, prepareOlderEncryptedInboxPreviews } from "./inboxPreviewSources";
import { filterInboxDirectMessages } from "./inboxFilterPolicy";
import { buildDirectMessageInboxConversation } from "./inboxConversationBuilders";
import { withDecryptedInboxPreviews } from "./decryptedInboxPreviews";
import { retirePrivateProfileSession } from "@/live/privateProfileSession";
import { clearEncryptedPreviews } from "@/live/privateChat/encryptedPreviewMemory";

describe("confirmed encrypted DM inbox rows", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    clearEncryptedPreviews();
    f.inbox.mockResolvedValue({ Ok: [{ conversation_id: "dm", peer: { toText: () => "peer" }, last_message_at_ms: 2_000n, message_count: 1n }] });
  });

  it("waits for the latest saved DM preview on sign-in without caching its text in inbox metadata", async () => {
    let release!: (message: unknown) => void;
    f.preview.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const loaded = vi.fn();
    const pending = fetchIcpDirectConversations("me", () => []).then(rows => { loaded(); return rows; });
    await vi.waitFor(() => expect(f.preview).toHaveBeenCalledWith(expect.anything(), "me", "dm"));
    expect(loaded).not.toHaveBeenCalled();
    expect(f.recent).not.toHaveBeenCalled();
    expect(f.latest).not.toHaveBeenCalled();
    release({ body: "Latest authenticated reply", author: "peer", sentAtMs: 2_000 });
    const rows = await pending;
    expect(rows[0]).toMatchObject({ id: "dm", other_user: { id: "peer" },
      last_message: { text: "", encrypted_preview_loading: true, encrypted_message_count: 1 } });
    expect(filterInboxDirectMessages({ conversations: rows, query: "", drafts: {}, isSupportUser: () => false })).toEqual(rows);
  });

  it("keeps the saved DM if this device cannot decrypt its preview", async () => {
    f.preview.mockRejectedValue(new Error("Verification unavailable"));
    const [row] = await fetchIcpDirectConversations("me", () => []);
    expect(row.last_message).toMatchObject({ text: "", author_id: null, encrypted_message_count: 1 });
    expect(row.updated_at).toBe(new Date(2_000).toISOString());
  });

  it("unlocks older previews on the full inbox without rereading the activity inventory", async () => {
    f.inbox.mockResolvedValue({ Ok: Array.from({ length: 10 }, (_, index) => ({
      conversation_id: `dm-${index}`, peer: { toText: () => "peer" }, last_message_at_ms: BigInt(2_000 - index), message_count: 1n,
    })) });
    const conversations = await fetchIcpDirectConversations("me", () => []);
    expect(f.preview).toHaveBeenCalledTimes(8);
    await prepareOlderEncryptedInboxPreviews("me", conversations, () => true);
    expect(f.inbox).toHaveBeenCalledOnce();
    expect(f.preview.mock.calls.slice(8).map(([, , id]) => id)).toEqual(["dm-8", "dm-9"]);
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
    f.preview.mockResolvedValue(undefined);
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
    await expect(fetchIcpDirectConversations("me", () => [])).rejects.toThrow("Private profile session retired");
    expect(f.preview).not.toHaveBeenCalled();
  });
});
