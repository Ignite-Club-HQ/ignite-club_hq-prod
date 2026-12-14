import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import dev from "../../../../deploy/opencloud/dev.json";
import prod from "../../../../deploy/opencloud/prod.json";

const decrypt = vi.hoisted(() => vi.fn());
vi.mock("../threadEncryption", () => ({ decryptThreadRecord: decrypt }));

const actor = {
  open_conversation_query: vi.fn(),
  open_conversation: vi.fn(),
  read_account_open_conversation: vi.fn(),
  list_latest_messages_page: vi.fn(),
  read_account_latest_inbox_messages: vi.fn(),
  send_message: vi.fn(),
  list_reactions: vi.fn(),
};
vi.mock("../domains", () => ({
  connectLiveMessagingDomain: vi.fn(async () => ({ actor })),
  connectLiveClubDomain: vi.fn(),
}));

import {
  clearWarmLiveLatestPages, listLiveLatestMessagesPage, readLiveInboxMessagePreviews, listLiveReactions, takeBundledPollResult, takeOpeningSenderAudience, noteLiveConversationWrite, QUERY_OPEN_WRITE_FENCE_MS,
} from "./messaging";
import { __resetChatOpenTrace, takeChatOpenBreakdown } from "@/lib/chatOpenTrace";

const ctxShape = { target: {}, identity: { getPrincipal: () => ({ toText: () => "me" }) } };
const ctx = ctxShape as never;
const bundle = (latest: number, id = "m1") => ({
  Ok: { page: { messages: [{ id }], next_sequence: [], latest_sequence: BigInt(latest) }, reactions: [], pins: [], polls: [] },
});

beforeEach(() => {
  vi.resetAllMocks();
  clearWarmLiveLatestPages();
  __resetChatOpenTrace();
});

afterEach(() => vi.unstubAllEnvs());

describe("first-page quick read", () => {
  const pinned = (inventory: typeof dev | typeof prod, index: number) => ({
    ...ctxShape, target: { provider: "icp", networkKind: "cloud_engine", status: "active",
      host: inventory.apiHost, canisterIds: { ...inventory.shared, ...inventory.groups[index].canisterIds } },
  }) as never;

  it.each([
    ["DEV G1", dev, 0], ["DEV G2", dev, 1], ["PROD G1", prod, 0], ["PROD G2", prod, 1],
  ] as const)("reads the first page on %s without waiting for either legacy method", async (_name, inventory, index) => {
    const blockedLegacy = new Promise<never>(() => {});
    actor.open_conversation_query.mockReturnValue(blockedLegacy);
    actor.open_conversation.mockReturnValue(blockedLegacy);
    actor.read_account_open_conversation.mockResolvedValueOnce(bundle(5, "protected"));
    const context = pinned(inventory, index);

    const page = await listLiveLatestMessagesPage(context, "protected-chat", null, 30);
    expect(page.messages[0].id).toBe("protected");
    expect(actor.read_account_open_conversation).toHaveBeenCalledExactlyOnceWith("protected-chat", 30);
    expect(actor.open_conversation_query).not.toHaveBeenCalled();
    expect(actor.open_conversation).not.toHaveBeenCalled();
    expect(takeChatOpenBreakdown("protected-chat", Date.now()).read_path).toBe("update");
  });

  it("preserves a protected refusal and never tries an older read on that target", async () => {
    actor.read_account_open_conversation.mockResolvedValueOnce({ Err: "Conversation access forbidden" });
    await expect(listLiveLatestMessagesPage(pinned(prod, 0), "protected-chat", null, 30)).rejects.toThrow("access forbidden");
    expect(actor.open_conversation_query).not.toHaveBeenCalled();
    expect(actor.open_conversation).not.toHaveBeenCalled();
    expect(actor.list_latest_messages_page).not.toHaveBeenCalled();
  });


  it("starts the name work for the newest other senders while the encrypted page opens", async () => {
    vi.stubEnv("IGNITE_LIVE_DEV_THREAD_VETKEYS", "1");
    vi.stubEnv("IGNITE_LIVE_OPENCLOUD_ENV", "opencloud-dev");
    const rows = Array.from({ length: 30 }, (_, i) => ({
      id: `message-${i}`,
      conversation_id: "chat",
      sequence: BigInt(i + 1),
      body: "ignite-thread-v1:ciphertext",
      sender: { toText: () => i === 29 ? "me" : `author-${i}` },
    }));
    actor.open_conversation_query.mockResolvedValueOnce({ Ok: {
      ...bundle(30).Ok, page: { ...bundle(30).Ok.page, messages: rows },
    } });
    let finish!: () => void;
    const delayingDecryption = new Promise<void>(resolve => { finish = resolve; });
    decrypt.mockImplementation(async (_ctx, _canister, row) => {
      await delayingDecryption;
      return { ...row, body: "Readable" };
    });
    const onOpeningSenders = vi.fn();
    let pageReady = false;
    const page = listLiveLatestMessagesPage(ctx, "chat", null, 30, onOpeningSenders).then(result => {
      pageReady = true;
      return result;
    });
    await vi.waitFor(() => expect(onOpeningSenders).toHaveBeenCalledOnce());
    expect(onOpeningSenders).toHaveBeenCalledWith(Array.from({ length: 29 }, (_, i) => `author-${28 - i}`));
    expect(pageReady).toBe(false);
    finish();
    expect((await page).messages[0].body).toBe("Readable");
  });

  it("makes the protected sender audience available before decryption and only to the same session and target", async () => {
    const owner = pinned(dev, 0);
    const foreignCanister = pinned(dev, 1);
    const foreignSession = { ...(owner as typeof ctxShape), identity: { ...ctxShape.identity } } as never;
    const sender = { toText: () => "author" };
    const summary = { conversation_id: "chat", kind: "team", club_id: ["club"], team_id: ["chat"], members: [sender] };
    actor.read_account_open_conversation.mockResolvedValueOnce({ Ok: {
      ...bundle(1).Ok,
      page: { ...bundle(1).Ok.page, messages: [{ conversation_id: "chat", sequence: 1n, sender }] },
      sender_audience: [summary],
    } });
    const audience = vi.fn();
    const page = await listLiveLatestMessagesPage(owner, "chat", null, 30, ids => {
      expect(ids).toEqual(["author"]);
      expect(decrypt).not.toHaveBeenCalled();
      expect(takeOpeningSenderAudience(foreignCanister, "chat")).toBeUndefined();
      expect(takeOpeningSenderAudience(foreignSession, "chat")).toBeUndefined();
      audience(takeOpeningSenderAudience(owner, "chat"));
    });
    expect(page.messages).toHaveLength(1);
    expect(audience).toHaveBeenCalledExactlyOnceWith({
      conversationId: "chat", kind: "team", clubId: "club", teamId: "chat", members: [sender],
    });
    expect(takeOpeningSenderAudience(owner, "chat")).toBeUndefined();
  });

  it("withholds opening sender hints on refusal or a mismatched conversation", async () => {
    const onOpeningSenders = vi.fn();
    actor.open_conversation_query.mockResolvedValueOnce({ Err: "Forbidden" });
    actor.open_conversation.mockResolvedValueOnce({ Err: "Forbidden" });
    await expect(listLiveLatestMessagesPage(ctx, "denied", null, 30, onOpeningSenders)).rejects.toThrow("Forbidden");

    actor.open_conversation_query.mockResolvedValueOnce({ Ok: {
      ...bundle(5).Ok, page: { ...bundle(5).Ok.page, messages: [{ id: "foreign", conversation_id: "different" }] },
    } });
    await listLiveLatestMessagesPage(ctx, "chat", null, 30, onOpeningSenders);
    expect(onOpeningSenders).not.toHaveBeenCalled();
  });

  it('isolates reactions and poll bundles even when mainnet and engine use the same conversation ID', async () => {
    const mainnet = { ...ctxShape, target: { host: 'https://mainnet.example.com', networkKind: 'public_mainnet', canisterIds: { messaging_domain: 'mainnet-chat' } } } as never;
    const engine = { ...ctxShape, target: { host: 'https://engine.example.com', networkKind: 'cloud_engine', canisterIds: { messaging_domain: 'engine-chat' } } } as never;
    actor.open_conversation_query.mockResolvedValueOnce({ Ok: { ...bundle(1).Ok,
      reactions: [{ message_id: 'm1', emoji: 'mainnet-private' }], polls: [{ poll: { id: 'same-poll' }, private: 'mainnet' }] } });
    await listLiveLatestMessagesPage(mainnet, 'same-chat', null, 30);
    actor.list_reactions.mockResolvedValue({ Ok: [{ message_id: 'm1', emoji: 'engine-own' }] });
    expect(await listLiveReactions(engine, 'same-chat')).toEqual([{ message_id: 'm1', emoji: 'engine-own' }]);
    expect(takeBundledPollResult('same-chat', 'same-poll', engine)).toBeNull();
    expect(takeBundledPollResult('same-chat', 'same-poll')).toBeNull();
    expect(takeBundledPollResult('same-chat', 'same-poll', mainnet)).toMatchObject({ private: 'mainnet' });
    expect(await listLiveReactions(mainnet, 'same-chat')).toEqual([{ message_id: 'm1', emoji: 'mainnet-private' }]);
  });

  it('does not apply mainnet sequence history or unavailable-method flags to engine chats', async () => {
    const mainnet = { ...ctxShape, target: { canisterIds: { messaging_domain: 'mainnet-chat' } } } as never;
    const engine = { ...ctxShape, target: { canisterIds: { messaging_domain: 'engine-chat' } } } as never;
    actor.open_conversation_query.mockResolvedValueOnce(bundle(100, 'mainnet'));
    await listLiveLatestMessagesPage(mainnet, 'same-chat', null, 30);
    actor.open_conversation_query.mockResolvedValueOnce(bundle(1, 'engine'));
    expect((await listLiveLatestMessagesPage(engine, 'same-chat', null, 30)).messages[0].id).toBe('engine');
    actor.open_conversation_query.mockRejectedValueOnce(new Error('Canister has no query method'));
    actor.open_conversation.mockResolvedValue(bundle(1));
    await listLiveLatestMessagesPage(mainnet, 'older-chat', null, 30);
    actor.open_conversation_query.mockResolvedValueOnce(bundle(2, 'engine-again'));
    expect((await listLiveLatestMessagesPage(engine, 'another-chat', null, 30)).messages[0].id).toBe('engine-again');
  });

  it('a mainnet write fence does not delay a different engine chat', async () => {
    const mainnet = { ...ctxShape, target: { canisterIds: { messaging_domain: 'mainnet-chat' } } } as never;
    const engine = { ...ctxShape, target: { canisterIds: { messaging_domain: 'engine-chat' } } } as never;
    noteLiveConversationWrite('same-chat', Date.now(), mainnet);
    actor.open_conversation_query.mockResolvedValue(bundle(1, 'engine'));
    expect((await listLiveLatestMessagesPage(engine, 'same-chat', null, 30)).messages[0].id).toBe('engine');
    expect(actor.open_conversation).not.toHaveBeenCalled();
  });
  it("coalesces concurrent cold reads of the same caller, target and page", async () => {
    actor.open_conversation_query.mockResolvedValue(bundle(5));
    await Promise.all([listLiveLatestMessagesPage(ctx, 'new-thread', null, 30), listLiveLatestMessagesPage(ctx, 'new-thread', null, 30)]);
    expect(actor.open_conversation_query).toHaveBeenCalledTimes(1);
  });

  it('never shares in-flight pages across accounts or target canisters', async () => {
    actor.open_conversation_query.mockResolvedValue(bundle(5));
    const otherAccount = { target: {}, identity: { getPrincipal: () => ({ toText: () => 'other' }) } } as never;
    const otherTarget = { target: { canisterIds: { messaging_domain: 'other-service' } }, identity: { getPrincipal: () => ({ toText: () => 'me' }) } } as never;
    await Promise.all([listLiveLatestMessagesPage(ctx, 'same-thread', null, 30), listLiveLatestMessagesPage(otherAccount, 'same-thread', null, 30), listLiveLatestMessagesPage(otherTarget, 'same-thread', null, 30)]);
    expect(actor.open_conversation_query).toHaveBeenCalledTimes(3);
  });

  it('retires failed reads so a later open actually retries authorization', async () => {
    actor.open_conversation_query.mockResolvedValue({ Err: 'Forbidden' });
    actor.open_conversation.mockResolvedValue({ Err: 'Forbidden' });
    await expect(listLiveLatestMessagesPage(ctx, 'denied-thread', null, 30)).rejects.toThrow();
    actor.open_conversation_query.mockResolvedValue(bundle(5));
    await listLiveLatestMessagesPage(ctx, 'denied-thread', null, 30);
    expect(actor.open_conversation_query).toHaveBeenCalledTimes(2);
  });

  it("serves the first page from the quick read without the consensus call", async () => {
    actor.open_conversation_query.mockResolvedValue(bundle(5));
    const page = await listLiveLatestMessagesPage(ctx, "c1", null, 50);
    expect(page.messages[0].id).toBe("m1");
    expect(actor.open_conversation).not.toHaveBeenCalled();
    expect(takeChatOpenBreakdown("c1", Date.now()).read_path).toBe("query");
  });

  it("falls back to the consensus read when the quick read is refused", async () => {
    actor.open_conversation_query.mockResolvedValue({ Err: "Club chat access forbidden" });
    actor.open_conversation.mockResolvedValue({ Err: "Club chat access forbidden" });
    await expect(listLiveLatestMessagesPage(ctx, "c1", null, 50)).rejects.toThrow(/forbidden/);
    expect(actor.open_conversation).toHaveBeenCalledTimes(1);
  });

  it("falls back when the quick read traps (protected account mode)", async () => {
    actor.open_conversation_query.mockRejectedValue(new Error("Use protected consensus account read"));
    actor.open_conversation.mockResolvedValue(bundle(5, "fresh"));
    const page = await listLiveLatestMessagesPage(ctx, "c1", null, 50);
    expect(page.messages[0].id).toBe("fresh");
    expect(takeChatOpenBreakdown("c1", Date.now()).read_path).toBe("query_refused_update");
  });

  it("uses the consensus read for 8 seconds after this device sends to the chat", async () => {
    actor.open_conversation.mockResolvedValue(bundle(6));
    noteLiveConversationWrite("c1", Date.now());
    await listLiveLatestMessagesPage(ctx, "c1", null, 50);
    expect(QUERY_OPEN_WRITE_FENCE_MS).toBe(8_000);
    expect(actor.open_conversation_query).not.toHaveBeenCalled();
    expect(actor.open_conversation).toHaveBeenCalledTimes(1);
  });

  it("rejects a quick read older than a page this device already saw", async () => {
    actor.open_conversation.mockResolvedValueOnce(bundle(9));
    noteLiveConversationWrite("c1", Date.now());
    await listLiveLatestMessagesPage(ctx, "c1", null, 50); // consensus, sees 9
    noteLiveConversationWrite("c1", Date.now() - QUERY_OPEN_WRITE_FENCE_MS - 1);
    actor.open_conversation_query.mockResolvedValue(bundle(7, "stale"));
    actor.open_conversation.mockResolvedValue(bundle(9, "fresh"));
    const page = await listLiveLatestMessagesPage(ctx, "c1", null, 50);
    expect(page.messages[0].id).toBe("fresh");
  });

  it("stops trying the quick read on a service without it", async () => {
    actor.open_conversation_query.mockRejectedValue(new Error("Canister has no query method 'open_conversation_query'"));
    actor.open_conversation.mockResolvedValue(bundle(1));
    await listLiveLatestMessagesPage(ctx, "c1", null, 50);
    await listLiveLatestMessagesPage(ctx, "c2", null, 50);
    expect(actor.open_conversation_query).toHaveBeenCalledTimes(1);
  });
});

describe("latest inbox previews", () => {
  const row = (conversation_id: string) => ({ conversation_id, sequence: 1n, body: "Hello" });

  it("deduplicates thread IDs, limits batch size, and leaves omitted threads hidden", async () => {
    const ids = Array.from({ length: 22 }, (_, i) => `thread-${i}`);
    actor.read_account_latest_inbox_messages.mockImplementation(async (chunk: string[]) => ({
      Ok: chunk.filter(id => id !== "thread-4").map(id => [id, [row(id)]]),
    }));
    const previews = await readLiveInboxMessagePreviews(ctx, [...ids, ids[0]]);
    expect(actor.read_account_latest_inbox_messages.mock.calls).toEqual([[ids.slice(0, 20)], [ids.slice(20)]]);
    expect(previews.size).toBe(21);
    expect(previews.has("thread-4")).toBe(false);
    expect(actor.list_latest_messages_page).not.toHaveBeenCalled();
    expect(actor.open_conversation).not.toHaveBeenCalled();
  });

  it("falls back only when the deployed canister lacks the batch endpoint", async () => {
    actor.read_account_latest_inbox_messages.mockRejectedValueOnce(new Error("Canister has no update method"));
    actor.list_latest_messages_page.mockResolvedValue({
      Ok: { messages: [row("legacy")], latest_sequence: 1n, next_sequence: [] },
    });
    expect((await readLiveInboxMessagePreviews(ctx, ["legacy"])).get("legacy")?.message.body).toBe("Hello");
    expect(actor.list_latest_messages_page).toHaveBeenCalledExactlyOnceWith("legacy", [], 1);
    actor.list_latest_messages_page.mockClear();

    actor.read_account_latest_inbox_messages.mockResolvedValue({ Err: "Inbox preview authorization changed" });
    await expect(readLiveInboxMessagePreviews(ctx, ["legacy"])).rejects.toThrow("authorization changed");
    expect(actor.list_latest_messages_page).not.toHaveBeenCalled();
  });
});
