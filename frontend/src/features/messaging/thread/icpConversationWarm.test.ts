import { beforeEach, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { warmIcpConversations } from "./icpConversationWarm";

const fixture = vi.hoisted(() => ({
  target: vi.fn(),
  encrypted: vi.fn(),
  ready: vi.fn(),
  regular: vi.fn(),
  direct: vi.fn(),
  route: vi.fn(),
}));
vi.mock("@/live/loadBackendRouting", () => ({ tryGetActiveIcpTarget: fixture.target }));
vi.mock("@/live/privateChat/automaticSetup", () => ({
  isAutomaticDevTarget: fixture.encrypted, warmEncryptedDm: fixture.ready,
}));
vi.mock("@/live/features/messaging", () => ({ warmLiveLatestMessagesPage: fixture.regular, getLiveDirectConversation: fixture.direct }));
vi.mock("@/live/featureRouter", () => ({ withFeatureBackend: fixture.route }));

const dm = { kind: "dm", id: "dm-1" } as const;
const club = { kind: "club", id: "club-1" } as const;
const target = { networkKind: "cloud_engine", host: "example.test", canisterIds: {} };

beforeEach(() => {
  vi.resetAllMocks();
  fixture.target.mockReturnValue(target);
  fixture.route.mockImplementation(async (_, handler) => handler.icp({ target, identity: { getPrincipal: () => ({ toText: () => "alice" }) } }));
});

it("warms an encrypted DM through its authorized reader on tap", async () => {
  fixture.encrypted.mockReturnValue(true);
  const client = new QueryClient();
  fixture.direct.mockResolvedValue({ id: "dm-1", participant_1: "alice", participant_2: "peer" });
  await warmIcpConversations(client, "alice", [dm]);
  expect(client.getQueryData(["dm-conversation", "dm-1", "alice", true])).toEqual({ id: "dm-1", participant_1: "alice", participant_2: "peer" });
  expect(client.getQueryData(["dm-conversation", "dm-1", "other", true])).toBeUndefined();
  expect(fixture.ready).toHaveBeenCalledWith("alice", "dm-1", expect.stringContaining("alice"));
  expect(fixture.regular).not.toHaveBeenCalled();
});

it("uses the regular reader for club and unencrypted direct chats", async () => {
  fixture.encrypted.mockReturnValue(false);
  await warmIcpConversations(new QueryClient(), "alice", [dm, club]);
  expect(fixture.regular).toHaveBeenCalledTimes(2);
  expect(fixture.ready).not.toHaveBeenCalled();
});
