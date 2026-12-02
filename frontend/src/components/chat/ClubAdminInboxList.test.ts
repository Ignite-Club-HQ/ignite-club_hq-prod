import { beforeEach, expect, it, vi } from "vitest";
import { fetchClubAdminConversations } from "./ClubAdminInboxList";
import { buildClubAdminInboxConversation } from "@/features/messaging/inbox/inboxConversationBuilders";

const mock = vi.hoisted(() => ({
  scope: vi.fn(), club: vi.fn(), threads: vi.fn(), latest: vi.fn(), profiles: vi.fn(), legacy: vi.fn(),
}));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: () => true }));
vi.mock("@/live/privateClubNameDisplayMode", () => ({ privateClubNameDisplaysEnabled: () => true }));
vi.mock("@/live/featureRouter", () => ({ withFeatureBackend: mock.scope }));
vi.mock("@/live/features/club", () => ({ getLiveClubProfile: mock.club }));
vi.mock("@/live/features/membership", () => ({ getLiveMyRoleGrants: async () => [] }));
vi.mock("@/live/features/homeFeed", () => ({ deriveLiveMemberships: () => ({ clubAdminClubIds: ["north", "south"] }) }));
vi.mock("@/live/features/messaging", () => ({ listLiveClubAdminThreads: mock.threads, listLiveLatestMessagesPage: mock.latest }));
vi.mock("@/live/relationshipProfileRead", () => ({ readRelationshipProfiles: mock.profiles }));
vi.mock("@/lib/profileCache", () => ({ fetchProfilesWithCache: mock.legacy }));

const scope = { target: {}, identity: { getPrincipal: () => ({ toText: () => "viewer" }) } };

beforeEach(() => {
  vi.resetAllMocks();
  mock.scope.mockImplementation((_feature, providers) => providers.icp(scope));
  mock.club.mockImplementation(async (_ctx, id) => [{ name: id, logo_url: [] }]);
  mock.threads.mockImplementation(async (_ctx, club) => [{ id: `${club}-thread`, member: "member" }]);
  mock.latest.mockImplementation(async (_ctx, id) => ({
    messages: [{ sender: { toText: () => id === "south-thread" ? "co-admin" : "member" }, body: "Hello", created_at_ms: 1_700_000_000_000n, attachment: [] }],
  }));
});

it("unlocks member and sender names for each exact club, with no general profile read", async () => {
  mock.profiles.mockImplementation(async (_ctx, _ids, relationship) => relationship.resource === "north"
    ? [{ account_id: "member", display_name: "Taylor", avatar_ref: ["avatar"] }]
    : [{ account_id: "member", display_name: "Taylor", avatar_ref: [] }, { account_id: "co-admin", display_name: "Riley", avatar_ref: [] }]);

  const rows = await fetchClubAdminConversations("viewer");
  expect(mock.profiles.mock.calls.map(([, ids, relationship]) => [ids, relationship])).toEqual(expect.arrayContaining([
    [["member"], { kind: "club", resource: "north" }],
    [["member", "co-admin"], { kind: "club", resource: "south" }],
  ]));
  expect(mock.legacy).not.toHaveBeenCalled();
  expect(rows.find(row => row.club_id === "north")).toMatchObject({ member_name: "Taylor", member_avatar: "avatar", last_author_name: "Taylor" });
  const south = rows.find(row => row.club_id === "south")!;
  expect(buildClubAdminInboxConversation({ conversation: south, currentUserId: "viewer" }).lastMessage?.author).toBe("Riley");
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
