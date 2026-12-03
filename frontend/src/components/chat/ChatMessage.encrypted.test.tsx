import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { useRef, useSyncExternalStore } from "react";
import { EncryptedScreenSession, encryptedReactionRows } from "@/live/privateChat/screenSession";
import type { EncryptedDmReaction, VetKeysDmTransport } from "@/live/privateChat/vetkeysDmTransport";
import { ChatRowAdapter } from "./chatVirtuosoRows";
import { createChatRowSignature } from "./chatRowSignature";

const calls = vi.hoisted(() => ({ react: vi.fn(), legacyMutation: vi.fn() }));
vi.mock("@/hooks/useBlockedUsers", () => ({ useBlockedUsers: () => ({ isBlocked: () => false }) }));
vi.mock("@/hooks/useAuth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/useAuth")>(),
  useAuth: () => ({ user: { id: "me" } }),
}));
vi.mock("@/live/features/messaging", () => ({ toggleLiveReaction: calls.legacyMutation }));
vi.mock("@/lib/haptics", () => ({ hapticImpactLight: vi.fn() }));
vi.mock("./MessageContent", () => ({ MessageContent: ({ text }: { text: string }) => <span>{text}</span> }));
vi.mock("./MessageReactions", async (importOriginal) => ({
  ...await importOriginal<typeof import("./MessageReactions")>(),
  MessageReactionsPopover: ({ isOpen, onReact }: { isOpen: boolean; onReact: (emoji: string) => void }) =>
    isOpen ? <>
      <button onClick={() => onReact("thumbsup")}>React with thumbs up</button>
      <button onClick={() => onReact("like")}>React with heart</button>
    </> : null,
}));
vi.mock("./MessageActionSheet", () => ({
  MessageActionSheet: ({ open, canReply, onReply, onReport }: {
    open: boolean; canReply: boolean; onReply: () => void; onReport?: () => void;
  }) => open ? <div>
    {canReply && <button onClick={onReply}>Reply</button>}
    {onReport && <button onClick={onReport}>Report Message</button>}
  </div> : null,
}));

import { ChatMessage } from "./ChatMessage";
import { GroupChatMessageRow } from "./GroupChatMessageRow";

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it("opens the common actions on hold and delegates encrypted reactions without touching legacy storage", () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const reply = vi.fn();
  render(<QueryClientProvider client={client}><MemoryRouter>
    <ChatMessage id="original" text="A private hello" authorId="peer" timestamp="8:51 AM" isOwn={false}
      messageType="dm" currentUserId="me" queryKey={["dm-messages", "thread"]} onReply={reply} reactions={[]}
      onEncryptedReaction={calls.react} />
  </MemoryRouter></QueryClientProvider>);
  const bubble = screen.getByText("A private hello", { selector: ".chat-bubble-stable span" });
  fireEvent.touchStart(bubble, { touches: [{ clientX: 2, clientY: 3 }] });
  act(() => vi.advanceTimersByTime(400));
  expect(screen.queryByRole("button", { name: "Report Message" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  expect(reply).toHaveBeenCalledWith({ id: "original", text: "A private hello", authorName: null });
  fireEvent.click(screen.getByRole("button", { name: "React with thumbs up" }));
  expect(calls.react).toHaveBeenCalledWith("original", "thumbsup");
  expect(calls.legacyMutation).not.toHaveBeenCalled();
  expect(client.getQueryData(["dm-messages", "thread"])).toBeUndefined();
});

it("replaces and removes a reaction in a virtualized encrypted DM during scroll before acknowledgement", async () => {
  const receipt = { messageId: "original", author: "me", revision: 2n, emoji: "like" };
  let finish!: (reaction: EncryptedDmReaction) => void;
  const write = new Promise<EncryptedDmReaction>(resolve => { finish = resolve; });
  const wire = {
    setReaction: vi.fn().mockReturnValueOnce(write).mockReturnValueOnce(new Promise(() => {})),
    readReactions: vi.fn(async () => [{ ...receipt, author: "peer", revision: 1n, emoji: "clap" }]),
    readPage: vi.fn(async () => ({
      messages: [{ id: "original", author: "peer", sequence: 1n, sentAtMs: 0, body: "A private hello", delivery: "confirmed" }],
      reactions: [{ ...receipt, revision: 1n, emoji: "thumbsup" }],
    })),
  } as unknown as VetKeysDmTransport;
  const session = new EncryptedScreenSession({ principal: "me", conversationId: "thread", mailbox: "fixture" }, wire, vi.fn());
  await session.refresh();
  vi.useFakeTimers();
  const client = new QueryClient();
  function Bubble() {
    const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
    const row = { id: "original", reactions: encryptedReactionRows(snapshot, "original", "me") };
    const rows = useRef([row]);
    rows.current = [row];
    const indices = useRef(new Map([["original", 0]]));
    const user = useRef("me");
    const renderRow = useRef((message: typeof row) =>
      <ChatMessage id={message.id} text="A private hello" authorId="peer" timestamp="8:51 AM" isOwn={false}
        messageType="dm" currentUserId="me" queryKey={["dm-messages", "thread"]} reactions={message.reactions}
        onEncryptedReaction={(id, emoji) => { void session.toggleReaction(id, emoji); }} />);
    return <div data-chat-virtualized="true"><div data-testid="dm-viewport">
      <ChatRowAdapter message={row} signature={createChatRowSignature(row, 0, [row], "me")}
        renderItemRef={renderRow} uniqueMessagesRef={rows} indexByIdRef={indices} currentUserIdRef={user} />
    </div></div>;
  }
  render(<QueryClientProvider client={client}><MemoryRouter><Bubble /></MemoryRouter></QueryClientProvider>);
  const bubble = screen.getByText("A private hello", { selector: ".chat-bubble-stable span" });
  expect(screen.getByRole("button", { name: "1 thumbsup reaction, you reacted" })).toBeVisible();
  fireEvent.touchStart(bubble, { touches: [{ clientX: 2, clientY: 3 }] });
  act(() => vi.advanceTimersByTime(400));
  fireEvent.scroll(screen.getByTestId("dm-viewport"));
  fireEvent.click(screen.getByRole("button", { name: "React with heart" }));
  expect(screen.getByRole("button", { name: "1 like reaction, you reacted" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "1 thumbsup reaction, you reacted" })).toBeNull();
  expect(session.getSnapshot().reactions.get("original")?.[0]?.emoji).toBe("thumbsup");
  await act(async () => { finish(receipt); await write; });
  expect(screen.getByRole("button", { name: "1 like reaction, you reacted" })).toBeVisible();
  fireEvent.scroll(screen.getByTestId("dm-viewport"));
  await act(async () => { session.refreshReaction(1n); });
  expect(screen.queryByRole("button", { name: "1 clap reaction" })).toBeNull();
  act(() => { void session.toggleReaction("original", "like"); });
  expect(screen.queryByRole("button", { name: "1 like reaction, you reacted" })).toBeNull();
  expect(session.getSnapshot().reactions.get("original")?.[0]?.emoji).toBe("like");
  act(() => vi.advanceTimersByTime(260));
  expect(screen.getByRole("button", { name: "1 clap reaction" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "1 like reaction, you reacted" })).toBeNull();
  expect(calls.legacyMutation).not.toHaveBeenCalled();
  act(() => session.close());
});

it("shows the encrypted DM send state as text before delivery, after failure, and on confirmation", () => {
  const client = new QueryClient();
  const message = (deliveryStatus?: "sending" | "failed", groupedWithNext = true) =>
    <QueryClientProvider client={client}><MemoryRouter>
      <ChatMessage id="same-message-id" text="Hello" authorId="me" timestamp="8:51 AM" isOwn
        messageType="dm" currentUserId="me" queryKey={["dm-messages", "thread"]} reactions={[]}
        deliveryStatus={deliveryStatus} groupedWithNext={groupedWithNext} />
    </MemoryRouter></QueryClientProvider>;

  const chat = render(message("sending"));
  expect(screen.getByRole("status")).toHaveTextContent("Sending…");
  expect(screen.queryByText("Sent")).toBeNull();

  chat.rerender(message("failed"));
  expect(screen.getByRole("status")).toHaveTextContent("Send failed");
  expect(screen.queryByText("Sending…")).toBeNull();

  chat.rerender(message(undefined, false));
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByText("Sent")).toBeVisible();
});

it.each(["team", "club", "club_admin", "broadcast", "dm"] as const)("shows the shared sending label for a queued %s message", (messageType) => {
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>
    <ChatMessage id="queued-message" text="Hello" authorId="me" timestamp="8:51 AM" isOwn
      messageType={messageType} currentUserId="me" queryKey={["messages", "thread"]} reactions={[]} />
  </MemoryRouter></QueryClientProvider>);
  expect(screen.getByRole("status")).toHaveTextContent("Sending…");
  expect(screen.queryByText("Sent")).toBeNull();
});

it.each(["temp-message", "queued-message"])("shows Sending in a group until %s is confirmed", (pendingId) => {
  const client = new QueryClient();
  const message = (id: string, groupedWithNext: boolean) => {
    const msg = { id, group_id: "group", author_id: "me", text: "Hello", created_at: "2026-12-01T08:51:00Z", image_url: null, reply_to_id: null };
    return <QueryClientProvider client={client}><MemoryRouter>
      <GroupChatMessageRow msg={msg} messagesById={new Map([[id, msg]])} isOwnMessage isAdmin={false}
        highlightedMessageId={null} messageReactions={[]} userId="me" getProfile={() => null}
        readFrontier={{}} readCounts={{}} handleReply={vi.fn()} handleEdit={vi.fn()}
        deleteMessageMutation={{ mutate: vi.fn() }} toggleReactionMutation={{ mutate: vi.fn() }}
        groupedWithNext={groupedWithNext} />
    </MemoryRouter></QueryClientProvider>;
  };

  const chat = render(message(pendingId, true));
  expect(screen.getByRole("status")).toHaveTextContent("Sending…");
  expect(screen.queryByText("Sent")).toBeNull();

  chat.rerender(message("confirmed-message", false));
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByText("Sent")).toBeVisible();
});
