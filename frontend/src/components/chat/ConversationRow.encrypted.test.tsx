import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { ConversationRow, type UnifiedConversationLike } from "./ConversationRow";
import { AnonymousIdentity } from "@icp-sdk/core/agent";
import type { FeatureBackendContext } from "@/live/featureRouter";
import { retirePrivateProfileSession } from "@/live/privateProfileSession";
import { rememberThreadPreview, threadPreviewRef } from "@/live/threadPreviewMemory";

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

it("renders a club message only when its matching preview arrives", () => {
  const client = new QueryClient();
  const ctx: FeatureBackendContext = {
    identity: new AnonymousIdentity(),
    target: { provider: "icp", alias: "fixture", networkKind: "cloud_engine", deploymentClass: "cloud_engine",
      host: "https://fixture.invalid", canisterIds: {} },
  };
  const record = { conversation_id: "club", sequence: 2n };
  const row: UnifiedConversationLike = {
    type: "club", id: "club", key: "club-club", name: "Riverdogs", link: "/messages/club/club", lastActivity: "2026-12-02T00:00:00Z",
    unreadCount: 1, isMuted: false,
    lastMessage: { text: "", author: "Paul", created_at: "2026-12-02T00:00:00Z", encrypted_thread_preview: threadPreviewRef(ctx, record) },
  };
  render(<QueryClientProvider client={client}><MemoryRouter>
    <ConversationRow item={row} eventTitleMap={{}} vaultFolderNameMap={{}} vaultFileNameMap={{}} />
  </MemoryRouter></QueryClientProvider>);
  expect(screen.getByRole("link", { name: /Riverdogs/ })).toHaveAttribute("href", "/messages/club/club");
  expect(screen.queryByText(/no messages yet|Paul:/i)).toBeNull();
  act(() => rememberThreadPreview(ctx, { ...record, sequence: 1n }, "Older message from another sender"));
  expect(screen.queryByText("Older message from another sender")).toBeNull();
  act(() => rememberThreadPreview(ctx, record, "Latest club message"));
  expect(screen.getByText(/Latest club message/)).toBeTruthy();
  expect(screen.getByText(/Paul:/)).toBeTruthy();
  act(() => retirePrivateProfileSession());
  expect(screen.queryByText(/Latest club message|Paul:/i)).toBeNull();
});
