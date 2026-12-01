import { afterEach, describe, expect, it } from "vitest";
import {
  addPendingEncryptedSend, clearEncryptedPreviews, confirmPendingEncryptedSend, dropPendingEncryptedSend,
  failPendingEncryptedSend, readEncryptedOutgoingThreads, retireConfirmedEncryptedSends,
} from "@/live/privateChat/encryptedPreviewMemory";
import { withEncryptedOutgoingDms } from "./encryptedOutgoingInbox";
import { buildDirectMessageInboxConversation } from "./inboxConversationBuilders";

const mailbox = "alice\u001fdev";
const id = "dm-v2-10";
const peer = { id: "bob", display_name: "Bob", avatar_url: null };
const sent = { id: "first", body: "First message", sentAtMs: 100, status: "sending" as const };
const receipt = { id: sent.id, body: sent.body, author: "alice", sentAtMs: 110, sequence: 1n, delivery: "confirmed" as const };
const project = (rows: Parameters<typeof withEncryptedOutgoingDms>[0] = [], query = "") =>
  withEncryptedOutgoingDms(rows, readEncryptedOutgoingThreads(mailbox), "alice", query, () => false);

describe("local encrypted DM inbox rows", () => {
  afterEach(clearEncryptedPreviews);

  it("shows the first send above an empty server inbox with a normal thread link", () => {
    const serverInbox = [];
    addPendingEncryptedSend(mailbox, id, peer, sent);
    expect(project(serverInbox)).toMatchObject([{
      id, name: "Bob", link: `/messages/dm/${id}`, unreadCount: 0,
      dmData: { last_message: { text: sent.body, encrypted_send_status: "sending" } },
    }]);
    expect(project(serverInbox, "alice")).toEqual([]);
    expect(serverInbox).toEqual([]);
    expect(readEncryptedOutgoingThreads("bob\u001fdev")).toEqual([]);
    expect(readEncryptedOutgoingThreads("alice\u001fprod")).toEqual([]);
  });

  it("bridges the confirmation gap and merges into one server row", () => {
    addPendingEncryptedSend(mailbox, id, peer, sent);
    confirmPendingEncryptedSend(mailbox, id, receipt);
    expect(project()[0]).toMatchObject({ id, dmData: { last_message: { text: sent.body, encrypted_send_status: undefined } } });
    const server = buildDirectMessageInboxConversation({
      conversation: { id, other_user: peer, last_message: { text: sent.body, created_at: new Date(110).toISOString(), author_id: "alice" } },
      currentUserId: "alice", unreadCount: 0, isSupport: false,
    });
    expect(project([server])).toHaveLength(1);
    retireConfirmedEncryptedSends(mailbox, id, 110);
    expect(project([server])).toEqual([server]);
    expect(readEncryptedOutgoingThreads(mailbox)).toEqual([]);
  });

  it("keeps a failed first send reopenable for retry until dismissal", () => {
    addPendingEncryptedSend(mailbox, id, peer, sent);
    failPendingEncryptedSend(mailbox, id, sent.id);
    expect(project()[0]).toMatchObject({ dmData: { last_message: { encrypted_send_status: "failed" } } });
    dropPendingEncryptedSend(mailbox, id, sent.id);
    expect(project()).toEqual([]);
    confirmPendingEncryptedSend(mailbox, id, receipt);
    expect(project()).toEqual([]);
  });

  it("shows a later local send even when an earlier receipt has a newer server timestamp", () => {
    addPendingEncryptedSend(mailbox, id, peer, sent);
    addPendingEncryptedSend(mailbox, id, peer, { ...sent, id: "second", body: "Second message", sentAtMs: 105 });
    confirmPendingEncryptedSend(mailbox, id, receipt);
    expect(project()[0].dmData).toMatchObject({ last_message: { text: "Second message", encrypted_send_status: "sending" } });
  });
});
