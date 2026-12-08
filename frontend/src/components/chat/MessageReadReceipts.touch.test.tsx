import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";

vi.mock("@/hooks/useBlockedUsers", () => ({ useBlockedUsers: () => ({ isBlocked: () => false }) }));
vi.mock("@/hooks/useAuth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/useAuth")>(),
  useAuth: () => ({ user: { id: "me" } }),
}));
vi.mock("@/live/features/messaging", () => ({ toggleLiveReaction: vi.fn() }));
vi.mock("@/lib/scrollMessageIntoLowerThird", () => ({ scrollMessageIntoLowerThird: vi.fn() }));
vi.mock("@/lib/haptics", () => ({ hapticImpactLight: vi.fn() }));
vi.mock("./MessageContent", () => ({ MessageContent: ({ text }: { text: string }) => <span>{text}</span> }));
vi.mock("./MessageReactions", async (importOriginal) => ({
  ...await importOriginal<typeof import("./MessageReactions")>(),
  MessageReactionsPopover: () => null,
}));
vi.mock("./MessageActionSheet", () => ({
  MessageActionSheet: ({ open, onReadReceipts }: { open: boolean; onReadReceipts?: () => void }) =>
    open && onReadReceipts ? <button onClick={onReadReceipts}>Read by</button> : null,
}));
vi.mock("./ReadReceiptSheet", () => ({
  ReadReceiptSheet: ({ open, messageId, contextId }: { open: boolean; messageId: string; contextId: string }) =>
    open ? <div role="dialog">{`Read receipts for ${contextId}/${messageId}`}</div> : null,
}));

import { ChatMessage } from "./ChatMessage";
import { GroupChatMessageRow } from "./GroupChatMessageRow";

it.each(["club", "group"] as const)("opens the exact sent %s message's receipts on touch with zero readers", async (kind) => {
  const client = new QueryClient();
  const id = "sent-message";
  const text = "Any readers yet?";
  const msg = { id, group_id: "thread", author_id: "me", text, created_at: "2026-12-01T08:51:00Z", image_url: null, reply_to_id: null };
  render(<QueryClientProvider client={client}><MemoryRouter>
    {kind === "group" ? (
      <GroupChatMessageRow msg={msg} messagesById={new Map([[id, msg]])} isOwnMessage isAdmin={false}
        highlightedMessageId={null} messageReactions={[]} userId="me" getProfile={() => null}
        readFrontier={{}} readCounts={{}} handleReply={vi.fn()} handleEdit={vi.fn()}
        deleteMessageMutation={{ mutate: vi.fn() }} toggleReactionMutation={{ mutate: vi.fn() }} />
    ) : (
      <ChatMessage id={id} text={text} authorId="me" timestamp="8:51 AM" isOwn contextId="thread"
        messageType="club" currentUserId="me" queryKey={["messages", "thread"]} readCount={0} />
    )}
  </MemoryRouter></QueryClientProvider>);
  const bubble = screen.getByText(text, { selector: ".chat-bubble-stable span" });
  fireEvent.touchStart(bubble, { touches: [{ clientX: 2, clientY: 3 }] });
  const action = await screen.findByRole("button", { name: "Read by" });
  fireEvent.touchEnd(bubble);
  fireEvent.click(action);
  expect(screen.getByRole("dialog")).toHaveTextContent("Read receipts for thread/sent-message");
});
