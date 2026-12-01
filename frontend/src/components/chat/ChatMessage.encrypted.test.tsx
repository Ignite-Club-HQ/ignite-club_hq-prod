import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ react: vi.fn(), legacyMutation: vi.fn() }));
vi.mock("@/hooks/useBlockedUsers", () => ({ useBlockedUsers: () => ({ isBlocked: () => false }) }));
vi.mock("@/live/features/messaging", () => ({ toggleLiveReaction: calls.legacyMutation }));
vi.mock("@/lib/haptics", () => ({ hapticImpactLight: vi.fn() }));
vi.mock("./MessageContent", () => ({ MessageContent: ({ text }: { text: string }) => <span>{text}</span> }));
vi.mock("./MessageReactions", () => ({
  MessageReactionsPopover: ({ isOpen, onReact }: { isOpen: boolean; onReact: (emoji: string) => void }) =>
    isOpen ? <button onClick={() => onReact("👍")}>React with thumbs up</button> : null,
  MessageReactionsDisplay: () => null,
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
  expect(calls.react).toHaveBeenCalledWith("original", "👍");
  expect(calls.legacyMutation).not.toHaveBeenCalled();
  expect(client.getQueryData(["dm-messages", "thread"])).toBeUndefined();
});
