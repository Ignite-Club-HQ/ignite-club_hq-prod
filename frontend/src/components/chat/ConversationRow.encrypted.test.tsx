import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { ConversationRow, type UnifiedConversationLike } from "./ConversationRow";

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: null }), useOptionalAuth: () => null }));

it("keeps the encrypted inbox row openable and shows only useful preview text", () => {
  const client = new QueryClient();
  const row: UnifiedConversationLike = {
    type: "dm", id: "1", key: "dm-1", name: "Alex", link: "/messages/dm/1", lastActivity: "",
    unreadCount: 0, isMuted: false,
  };
  const view = (text: string, sending = false) => (
    <QueryClientProvider client={client}><MemoryRouter>
      <ConversationRow currentUserId="me" eventTitleMap={{}} vaultFolderNameMap={{}} vaultFileNameMap={{}}
        item={{ ...row, dmData: { last_message: {
          text, encrypted_message_count: 1, encrypted_send_status: sending ? "sending" : undefined,
        } } }} />
    </MemoryRouter></QueryClientProvider>
  );
  const { rerender } = render(view(""));
  expect(screen.getByRole("link", { name: /Alex/ })).toHaveAttribute("href", "/messages/dm/1");
  expect(screen.queryByText(/encrypted message|start a conversation/i)).toBeNull();
  rerender(view("Last loaded reply"));
  expect(screen.getByText("Last loaded reply")).toBeTruthy();
  rerender(view("Optimistic reply", true));
  expect(screen.getByText("Optimistic reply")).toBeTruthy();
  expect(screen.queryByText(/sending/i)).toBeNull();
});
