import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { channel, removeChannel, from, onAuthStateChange, channels, mutationCalls, mutationOptions, mode, listLiveReadReceipts, listBroadcastReaders, markLiveRead, markChatRead, queryClient } = vi.hoisted(() => ({
  channel: vi.fn(), removeChannel: vi.fn(), from: vi.fn(), onAuthStateChange: vi.fn(), channels: new Map<string, any>(), mutationCalls: [] as string[][],
  mutationOptions: [] as any[],
  mode: process.env.IGNITE_TEST_BACKEND_MODE === "icp" ? "icp" : "supabase",
  listLiveReadReceipts: vi.fn(),
  listBroadcastReaders: vi.fn(),
  markLiveRead: vi.fn(),
  markChatRead: vi.fn(),
  queryClient: { invalidateQueries: vi.fn() },
}));
const supabaseMode = mode === "supabase";
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { channel, removeChannel, from, auth: { onAuthStateChange, getSession: vi.fn() }, rpc: vi.fn() },
}));
vi.mock("@/live/loadBackendRouting", () => ({
  isFeatureRoutedToIcp: () => mode === "icp",
}));
vi.mock("@/live/authBackendMode", () => ({
  resolveAuthBackend: () => mode,
}));
vi.mock('@/live/privateProfileSearchMode', () => ({ privateProfileSearchRehearsalEnabled: () => true }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_feature: string, providers: { supabase: () => unknown; icp: (ctx: unknown) => unknown }) =>
    mode === "icp" ? providers.icp({ identity: {}, target: {} }) : providers.supabase(),
}));
vi.mock("@/live/features/messaging", () => ({
  listLiveReadReceipts: (...args: unknown[]) => listLiveReadReceipts(...args),
  listLiveBroadcastMessageReaders: (...args: unknown[]) => listBroadcastReaders(...args),
  markLiveConversationRead: (...args: unknown[]) => markLiveRead(...args),
}));
vi.mock("@/lib/profileCache", () => ({
  selectCachedProfilesByIds: vi.fn().mockResolvedValue({ data: [] }),
  selectCachedProfileById: vi.fn().mockResolvedValue({ data: null }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => queryClient,
  useMutation: (options: any) => {
    mutationOptions.push(options);
    return { mutate: vi.fn((ids: string[]) => { mutationCalls.push(ids); options.onMutate?.(ids); }) };
  },
}));
vi.mock('@/lib/markChatScopeRead', () => ({ markChatScopeNotificationsRead: markChatRead }));

import { useMessageReads } from "./useMessageReads";

function queryResult() {
  const chain: any = {};
  chain.select = vi.fn(() => chain);
  chain.in = vi.fn(() => new Promise(() => {}));
  return chain;
}

function makeChannel(name: string) {
  const record: any = { name };
  record.on = vi.fn((_event: string, config: any, handler: (payload: any) => void) => {
    record.config = config; record.handler = handler; return record;
  });
  record.subscribe = vi.fn((handler: (status: string) => void) => { record.status = handler; return record; });
  channels.set(name, record);
  return record;
}

describe.runIf(supabaseMode)("useMessageReads realtime scoping", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    channels.clear();
    mutationCalls.length = 0;
    mutationOptions.length = 0;
    channel.mockImplementation(makeChannel);
    from.mockImplementation(() => queryResult());
  });

  it.each([
    ["team", "team-1", "team-1"],
    ["club", "club-1", "club-1"],
    ["group", "group-1", "group-1"],
    ["dm", "dm-1", "dm-1"],
    ["broadcast", "broadcast-feed", "broadcast"],
  ] as const)("subscribes %s reads using the correct scope filter", (type, contextId, scopeKey) => {
    renderHook(() => useMessageReads(type, contextId, ["message-1"], "user-1"));
    const record = channels.get(`message-reads-${type}-${contextId}`);
    expect(record.config).toEqual({
      event: "INSERT", schema: "public", table: "message_reads", filter: `scope_key=eq.${scopeKey}`,
    });
  });

  it("does not rebuild the channel when only the visible message window changes", () => {
    const { rerender } = renderHook(({ ids }) => useMessageReads("team", "team-1", ids, "user-1"), {
      initialProps: { ids: ["message-1"] },
    });
    const first = channels.get("message-reads-team-team-1");
    rerender({ ids: ["message-2", "message-3"] });
    expect(channel).toHaveBeenCalledTimes(1);
    expect(removeChannel).not.toHaveBeenCalledWith(first);
  });

  it("ignores realtime reads for messages outside the current visible window", async () => {
    const { result } = renderHook(() => useMessageReads("team", "team-1", ["message-1"], "user-1"));
    const record = channels.get("message-reads-team-team-1");
    await act(async () => record.handler({ new: { team_message_id: "foreign-message", user_id: "user-2" } }));
    expect(result.current.readCounts).toEqual({});
  });

  it("increments a visible read once and does not add the current user to the public frontier", async () => {
    const { result } = renderHook(() => useMessageReads("team", "team-1", ["message-1"], "user-1"));
    const record = channels.get("message-reads-team-team-1");
    await waitFor(() => expect(from).toHaveBeenCalledWith("message_reads"));
    await act(async () => record.handler({ new: { team_message_id: "message-1", user_id: "user-1" } }));
    expect(result.current.readCounts).toEqual({ "message-1": 1 });
    expect(result.current.readFrontier).toEqual({});
  });

  it("batches visible reads once and suppresses duplicate visibility notifications", async () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useMessageReads(
      "team", "team-1", ["message-1", "message-2"], "user-batch",
    ));

    act(() => {
      result.current.markMessagesAsRead(["message-1", "message-2"]);
      result.current.markMessagesAsRead(["message-1", "message-2"]);
      vi.advanceTimersByTime(1_000);
    });

    expect(mutationCalls).toEqual([["message-1", "message-2"]]);
    expect(result.current.readCounts).toEqual({ "message-1": 1, "message-2": 1 });
    unmount();
    vi.useRealTimers();
  });

  it("keeps unread state isolated when the authenticated user changes", () => {
    vi.useFakeTimers();
    const { result, rerender, unmount } = renderHook(({ userId }) => useMessageReads(
      "club", "club-1", ["message-1"], userId,
    ), { initialProps: { userId: "user-a" } });

    act(() => {
      result.current.markMessagesAsRead(["message-1"]);
      vi.advanceTimersByTime(1_000);
    });
    rerender({ userId: "user-b" });
    act(() => {
      result.current.markMessagesAsRead(["message-1"]);
      vi.advanceTimersByTime(1_000);
    });

    expect(mutationCalls).toEqual([["message-1"], ["message-1"]]);
    unmount();
    vi.useRealTimers();
  });

  it("reconciles on subscription and reconnect notifications", async () => {
    renderHook(() => useMessageReads("group", "group-1", ["message-1"], "user-1"));
    const record = channels.get("message-reads-group-group-1");
    const callsBefore = from.mock.calls.length;
    act(() => record.status("SUBSCRIBED"));
    await waitFor(() => expect(from.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it("removes the previous scope channel before subscribing to a new context", () => {
    const { rerender, unmount } = renderHook(({ id }) => useMessageReads("team", id, ["message-1"], "user-1"), {
      initialProps: { id: "team-1" },
    });
    const first = channels.get("message-reads-team-team-1");
    rerender({ id: "team-2" });
    const second = channels.get("message-reads-team-team-2");
    expect(removeChannel).toHaveBeenCalledWith(first);
    unmount();
    expect(removeChannel).toHaveBeenCalledWith(second);
  });
});

describe.runIf(!supabaseMode)("useMessageReads ICP receipt polling", () => {
  it('clears encrypted DM indicators and notifications after the read frontier is saved', async () => {
    renderHook(() => useMessageReads('dm', 'encrypted-dm', ['ciphertext-id'], 'reader'));
    const mutation = mutationOptions[0];
    await act(async () => mutation.mutationFn(['ciphertext-id']));
    expect(markLiveRead).toHaveBeenCalledWith({ identity: {}, target: {} }, 'encrypted-dm', 'ciphertext-id');
    mutation.onSuccess();
    expect(markChatRead).toHaveBeenCalledWith(expect.objectContaining({ userId: 'reader', scope: { kind: 'dm', conversationId: 'encrypted-dm' }, queryClient }));
    const args = markChatRead.mock.calls[0][0];
    args.refreshUnreadCount();
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['unread-count', 'reader'] });
  });
  it('releases failed encrypted read IDs so opening the message can try again', () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useMessageReads('dm', 'retry-dm', ['retry-ciphertext'], 'retry-reader'));
    act(() => { result.current.markMessagesAsRead(['retry-ciphertext']); vi.advanceTimersByTime(1000); });
    act(() => mutationOptions[0].onError(new Error('offline'), ['retry-ciphertext']));
    act(() => { result.current.markMessagesAsRead(['retry-ciphertext']); vi.advanceTimersByTime(1000); });
    expect(mutationCalls).toEqual([['retry-ciphertext'], ['retry-ciphertext']]);
    expect(markChatRead).not.toHaveBeenCalled();
    unmount();
    vi.useRealTimers();
  });
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    listLiveReadReceipts.mockResolvedValue([
      { messageId: "message-1", user: { toText: () => "user-2" }, read: true },
      { messageId: "outside-window", user: { toText: () => "user-3" }, read: true },
    ]);
    mutationCalls.length = 0;
    mutationOptions.length = 0;
    markLiveRead.mockReset().mockResolvedValue(undefined);
  });

  it('uses service-resolved readers for older broadcast messages instead of dropping later stored frontiers', async () => {
    listBroadcastReaders.mockResolvedValue([{ messageId: 'older', user: { toText: () => 'reader' }, read: true }]);
    const { result, unmount } = renderHook(() => useMessageReads('broadcast', 'broadcast', ['older'], 'viewer'));
    await waitFor(() => expect(result.current.readCounts).toEqual({ older: 1 }));
    expect(listBroadcastReaders).toHaveBeenCalledWith({ identity: {}, target: {} }, ['older']);
    expect(listLiveReadReceipts).not.toHaveBeenCalled();
    unmount();
  });

  it("maps only visible canister receipts without subscribing to Supabase realtime", async () => {
    const { result } = renderHook(() => useMessageReads(
      "team", "team-1", ["message-1", "message-2"], "user-1",
    ));

    await waitFor(() => expect(listLiveReadReceipts).toHaveBeenCalledWith(
      { identity: {}, target: {} },
      "team-1",
    ));
    expect(result.current.readCounts).toEqual({ "message-1": 1 });
    expect(result.current.readFrontier).toEqual({ "message-1": [
      { user_id: "user-2", display_name: null, avatar_url: null },
    ] });
    expect(channel).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it("deduplicates canister receipts and excludes the current user from the read frontier", async () => {
    listLiveReadReceipts.mockResolvedValue([
      { messageId: "message-1", user: { toText: () => "user-2" }, read: true },
      { messageId: "message-1", user: { toText: () => "user-2" }, read: true },
      { messageId: "message-1", user: { toText: () => "user-1" }, read: true },
      { messageId: "message-2", user: { toText: () => "user-3" }, read: true },
    ]);
    const { result } = renderHook(() => useMessageReads(
      "team", "team-1", ["message-1", "message-2"], "user-1",
    ));

    await waitFor(() => expect(result.current.readCounts).toEqual({ "message-1": 2, "message-2": 1 }));
    expect(result.current.readFrontier).toEqual({
      "message-1": [{ user_id: "user-2", display_name: null, avatar_url: null }],
      "message-2": [{ user_id: "user-3", display_name: null, avatar_url: null }],
    });
  });

  it("marks the last visible message through the canister read-frontier API", async () => {
    renderHook(() => useMessageReads(
      "team", "team-1", ["message-1", "message-2"], "user-1",
    ));
    const mutation = mutationOptions[0];

    await act(async () => mutation.mutationFn(["message-1", "message-2"]));

    expect(markLiveRead).toHaveBeenCalledWith({ identity: {}, target: {} }, "team-1", "message-2");
    expect(from).not.toHaveBeenCalled();
    expect(channel).not.toHaveBeenCalled();
  });
});
