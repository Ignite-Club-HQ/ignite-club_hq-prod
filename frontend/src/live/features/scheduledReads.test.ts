import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureBackendContext } from "../featureRouter";
import { listLiveScheduledMessages } from "./notifications";

const mocks = vi.hoisted(() => ({
  list: vi.fn(), legacyList: vi.fn(), connectMessaging: vi.fn(), decrypt: vi.fn(), encrypted: true,
}));
vi.mock("../domains", () => ({
  connectLiveNotificationQueue: async () => ({ actor: {
    read_account_list_scheduled: mocks.list, list_scheduled: mocks.legacyList,
  } }),
  connectLiveMessagingDomain: mocks.connectMessaging,
}));
vi.mock("../threadEncryptionMode", () => ({
  threadEncryptionBuild: () => mocks.encrypted,
  isEncryptedThreadBody: (body: string) => body.startsWith("encrypted:"),
}));
vi.mock("../threadEncryption", () => ({ decryptThreadText: mocks.decrypt }));

const principal = { toText: () => "author-1" };
const ctx = { target: {}, identity: { getPrincipal: () => principal } } as unknown as FeatureBackendContext;
function row(id: string, team: string, status: "Pending" | "Sent") {
  return {
    id, author: "author-1", chat_type: { Team: null }, team_id: [team], club_id: ["club-1"], group_id: [],
    conversation_id: [], body: `encrypted:${id}`, image_url: [], reply_to_id: [], scheduled_for_ms: 1n,
    status: { [status]: null }, sent_message_id: [], error_message: [], attempted_at_ms: [],
    recurrence: { None: null }, recurrence_until_ms: [], recurrence_parent_id: [], created_at_ms: 1n,
    updated_at_ms: 1n,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.encrypted = true;
  mocks.list.mockResolvedValue({ Ok: [row("matching", "team-1", "Pending"),
    row("other-team", "team-2", "Pending"), row("sent", "team-1", "Sent")] });
  mocks.connectMessaging.mockResolvedValue({ canisterId: "messaging" });
  mocks.decrypt.mockResolvedValue("Practice moved");
});

describe("scheduled message reads", () => {
  it("opens encryption only for the pending rows selected by the caller", async () => {
    const result = await listLiveScheduledMessages(ctx, "author-1", {
      include: message => message.teamId === "team-1" && message.status === "pending",
    });
    expect(mocks.list).toHaveBeenCalledWith("author-1", []);
    expect(result.map(({ id, body }) => [id, body])).toEqual([["matching", "Practice moved"]]);
    expect(mocks.decrypt).toHaveBeenCalledExactlyOnceWith(ctx, "messaging", {
      author: principal, conversation: "team-1", key: "sched:matching", reply: null,
    }, "encrypted:matching");
  });

  it("gets owning club metadata without opening any messages", async () => {
    const result = await listLiveScheduledMessages(ctx, "author-1", {
      include: message => message.id === "other-team", metadataOnly: true,
    });
    expect(result.map(({ id, clubId, body }) => [id, clubId, body])).toEqual([["other-team", "club-1", ""]]);
    expect(mocks.connectMessaging).not.toHaveBeenCalled();
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });

  it("preserves plaintext and the existing unfiltered response", async () => {
    mocks.encrypted = false;
    mocks.legacyList.mockResolvedValue({ Ok: [{ ...row("legacy", "team-1", "Sent"), body: "Practice moved" }] });
    const result = await listLiveScheduledMessages(ctx, "author-1");
    expect(mocks.legacyList).toHaveBeenCalledWith("author-1", []);
    expect(result.map(({ id, body }) => [id, body])).toEqual([["legacy", "Practice moved"]]);
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });
});
