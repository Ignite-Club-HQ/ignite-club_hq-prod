import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fetchClubAdminConversations } from "./ClubAdminInboxList";
import { buildClubAdminInboxConversation } from "@/features/messaging/inbox/inboxConversationBuilders";
import { readClubAdminInboxProfile } from "@/live/clubAdminInboxProfileHandoff";

const mock = vi.hoisted(() => ({
  scope: vi.fn(), club: vi.fn(), memberships: vi.fn(), threads: vi.fn(), latest: vi.fn(), profiles: vi.fn(), legacy: vi.fn(),
  icp: vi.fn(), from: vi.fn(),
}));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: mock.icp }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mock.from } }));
vi.mock("@/live/privateClubNameDisplayMode", () => ({ privateClubNameDisplaysEnabled: () => true }));
vi.mock("@/live/featureRouter", () => ({ withFeatureBackend: mock.scope }));
vi.mock("@/live/features/club", () => ({ getLiveClubProfile: mock.club }));
vi.mock("@/live/features/membership", () => ({ getLiveMyRoleGrants: async () => [] }));
vi.mock("@/live/features/homeFeed", () => ({ deriveLiveMemberships: mock.memberships }));
vi.mock("@/live/features/messaging", () => ({ listLiveClubAdminThreads: mock.threads, readLiveInboxMessagePreviews: mock.latest }));
vi.mock("@/live/relationshipProfileRead", () => ({ readRelationshipProfiles: mock.profiles }));
vi.mock("@/lib/profileCache", () => ({ fetchProfilesWithCache: mock.legacy }));

const scope = { target: {}, identity: { getPrincipal: () => ({ toText: () => "viewer" }) } };

beforeEach(() => {
  vi.resetAllMocks();
  mock.icp.mockReturnValue(true);
  mock.scope.mockImplementation((_feature, providers) => providers.icp(scope));
  mock.memberships.mockReturnValue({ clubIds: ["north", "south"], clubAdminClubIds: ["north", "south"] });
  mock.club.mockImplementation(async (_ctx, id) => [{ name: id, logo_url: [] }]);
  mock.threads.mockImplementation(async (_ctx, club) => [{ id: `${club}-thread`, member: "member" }]);
  mock.latest.mockImplementation(async (_ctx, ids: string[]) => new Map(ids.map(id => [id, {
    message: { sender: { toText: () => id === "south-thread" ? "co-admin" : "member" }, body: "Hello", created_at_ms: 1_700_000_000_000n, attachment: [] },
  }])));
});

afterEach(() => vi.unstubAllEnvs());

it("unlocks member and sender names for each exact club, with no general profile read", async () => {
  mock.profiles.mockImplementation(async (_ctx, _ids, relationship) => relationship.resource === "north"
    ? [{ account_id: "member", display_name: "Taylor", avatar_ref: ["avatar"] }]
    : [{ account_id: "member", display_name: "Taylor", avatar_ref: [] }, { account_id: "co-admin", display_name: "Riley", avatar_ref: [] }]);

  const rows = await fetchClubAdminConversations("viewer");
  expect(mock.latest).toHaveBeenCalledTimes(2);
  expect(mock.latest).toHaveBeenCalledWith(scope, ["north-thread"], { openFromMemory: true });
  expect(mock.latest).toHaveBeenCalledWith(scope, ["south-thread"], { openFromMemory: true });
  expect(mock.profiles.mock.calls.map(([, ids, relationship]) => [ids, relationship])).toEqual(expect.arrayContaining([
    [["member"], { kind: "club", resource: "north" }],
    [["member", "co-admin"], { kind: "club", resource: "south" }],
  ]));
  expect(mock.legacy).not.toHaveBeenCalled();
  expect(rows.find(row => row.club_id === "north")).toMatchObject({ member_name: "Taylor", member_avatar: "avatar", last_author_name: "Taylor" });
  const south = rows.find(row => row.club_id === "south")!;
  expect(buildClubAdminInboxConversation({ conversation: south, currentUserId: "viewer" }).lastMessage?.author).toBe("Riley");
});

it("starts previews and exact names for one club while another club’s directory is pending", async () => {
  let finishSlow!: (rows: unknown[]) => void;
  mock.threads.mockImplementation(async (_ctx, club) => club === "north"
    ? [{ id: "north-thread", member: "member" }]
    : new Promise(resolve => { finishSlow = resolve; }));
  mock.profiles.mockResolvedValue([{ account_id: "member", display_name: "Taylor", avatar_ref: [] }]);
  const completed = vi.fn();
  const pending = fetchClubAdminConversations("viewer").then(completed);
  try {
    await vi.waitFor(() => expect(mock.profiles).toHaveBeenCalledWith(scope, ["member"], { kind: "club", resource: "north" }, undefined));
    expect(completed).not.toHaveBeenCalled();
  } finally {
    finishSlow?.([]);
    await pending;
  }
  expect(completed).toHaveBeenCalledWith([expect.objectContaining({ id: "north-thread", member_name: "Taylor" })]);
});

it("keeps the message and a neutral label if a club's name read is denied", async () => {
  mock.profiles.mockImplementation(async (_ctx, _ids, relationship) => {
    if (relationship.resource === "north") throw new Error("Membership changed");
    return [{ account_id: "member", display_name: "Taylor", avatar_ref: [] }];
  });
  const rows = await fetchClubAdminConversations("viewer");
  expect(rows.find(row => row.club_id === "north")).toMatchObject({ member_name: "Member", last_text: "Hello", last_author_name: null });
  const south = rows.find(row => row.club_id === "south")!;
  expect(buildClubAdminInboxConversation({ conversation: south, currentUserId: "viewer" }).lastMessage?.author).toBe("Club admin");
  expect(mock.legacy).not.toHaveBeenCalled();
});

it("shows a non-admin member's sent thread with the club as the recipient", async () => {
  mock.memberships.mockReturnValue({ clubIds: ["north"], clubAdminClubIds: [] });
  mock.club.mockResolvedValue([{ name: "North Football Club", logo_url: ["club-logo"] }]);
  mock.threads.mockResolvedValue([{ id: "north-own-thread", member: "viewer" }]);
  mock.latest.mockResolvedValue(new Map([["north-own-thread", { message: {
    sender: { toText: () => "viewer" }, body: "Can you help?", created_at_ms: 1_700_000_000_000n, attachment: [],
  } }]]));
  const [thread] = await fetchClubAdminConversations("viewer");
  expect(mock.threads).toHaveBeenCalledExactlyOnceWith(scope, "north");
  expect(mock.profiles).not.toHaveBeenCalled();
  expect(buildClubAdminInboxConversation({ conversation: thread, currentUserId: "viewer" })).toMatchObject({
    id: "north-own-thread", name: "North Football Club Admin", avatarUrl: "club-logo",
    lastMessage: { text: "Can you help?", author: "You" },
  });
});

it("omits an untouched club-admin thread from the member's inbox", async () => {
  mock.memberships.mockReturnValue({ clubIds: ["north"], clubAdminClubIds: [] });
  mock.threads.mockResolvedValue([{ id: "north-own-thread", member: "viewer" }]);
  mock.latest.mockResolvedValue(new Map());
  expect(await fetchClubAdminConversations("viewer")).toEqual([]);
});

it("uses the existing email database policies to find a member's own club-admin message", async () => {
  mock.icp.mockReturnValue(false);
  mock.legacy.mockResolvedValue(new Map());
  const date = "2026-11-20T18:00:00Z";
  const rows: Record<string, Record<string, unknown>[]> = {
    user_roles: [],
    club_admin_conversations: [
      { id: "mine", club_id: "north", member_user_id: "viewer", updated_at: date },
      { id: "other", club_id: "north", member_user_id: "someone-else", updated_at: date },
      { id: "outside-club-filter", club_id: "south", member_user_id: "viewer", updated_at: date },
    ],
    clubs: [{ id: "north", name: "North FC" }],
    club_admin_messages: [{ conversation_id: "mine", author_id: "viewer", text: "Hello", created_at: date }],
  };
  mock.from.mockImplementation((table: string) => {
    let records = rows[table];
    const query = {
      select: () => query,
      eq: (key: string, value: string) => { records = records.filter(record => record[key] === value); return query; },
      in: (key: string, values: string[]) => { records = records.filter(record => values.includes(String(record[key]))); return query; },
      is: () => query,
      order: async () => ({ data: records, error: null }),
      then: (resolve: (value: { data: typeof records; error: null }) => void) => resolve({ data: records, error: null }),
    };
    return query;
  });
  const threads = await fetchClubAdminConversations("viewer", "north");
  expect(threads.map(thread => thread.id)).toEqual(["mine"]);
  expect(buildClubAdminInboxConversation({ conversation: threads[0], currentUserId: "viewer" }).name).toBe("North FC Admin");
  expect(mock.scope).not.toHaveBeenCalled();
});

it("hands off only the exact DEV inbox profile and discards it after a refused name read", async () => {
  vi.stubEnv("IGNITE_LIVE_OPENCLOUD_ENV", "opencloud-dev");
  const id = "club-admin-north-member";
  mock.memberships.mockReturnValue({ clubIds: ["north"] });
  mock.threads.mockResolvedValue([{ id, member: "member" }]);
  mock.profiles.mockResolvedValueOnce([{ account_id: "member", display_name: "Taylor", avatar_ref: ["avatar"] }])
    .mockRejectedValueOnce(new Error("Club membership changed"));

  await fetchClubAdminConversations("viewer");
  expect(readClubAdminInboxProfile("viewer", id, "member")?.profile).toMatchObject({
    id: "member", display_name: "Taylor", avatar_url: "avatar",
  });
  expect(readClubAdminInboxProfile("other-viewer", id, "member")).toBeUndefined();
  await fetchClubAdminConversations("viewer");
  expect(readClubAdminInboxProfile("viewer", id, "member")).toBeUndefined();
});
