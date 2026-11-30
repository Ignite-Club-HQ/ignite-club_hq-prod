// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { rememberSupportPeer } from "@/lib/systemUser";

const ME = "h5lly-yyaaa-aaac5-aadqq-cai";
const SUPPORT_SIGNER = "e4jpf-qqaaa-aaac5-aaegq-cai";
const ORDINARY_PEER = "fyeax-jqaaa-aaac5-aaeaq-cai";

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: ME }, decrementUnreadCount: vi.fn(), refreshUnreadCount: vi.fn() }),
  useOptionalAuth: () => ({ user: null, sessionRestoration: "signed-out" }),
}));
vi.mock("@/live/markChatScopeRead", () => ({ markChatScopeNotificationsRead: vi.fn() }));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: () => true }));

import { ConversationRow } from "./ConversationRow";

function renderRow(peerId: string, peerName: string) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ConversationRow
          item={{
            type: "dm",
            id: "dm-1",
            key: "dm-1",
            name: peerName,
            link: "/messages/dm-1",
            lastActivity: "2026-11-30T01:00:00.000Z",
            lastMessage: { text: "Welcome to Ignite", author: peerName, created_at: "2026-11-30T01:00:00.000Z" },
            unreadCount: 0,
            isMuted: false,
            canHide: false,
            dmData: { id: "dm-1", other_user: { id: peerId, display_name: peerName, avatar_url: null } },
          }}
          currentUserId={ME}
          eventTitleMap={{}}
          vaultFolderNameMap={{}}
          vaultFileNameMap={{}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Ignite Support inbox row", () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it("shows the Ignite mark for the remembered welcome chat", () => {
    rememberSupportPeer(ME, SUPPORT_SIGNER);
    const { container } = renderRow(SUPPORT_SIGNER, "Ignite Support");
    expect(container.querySelector("svg.lucide-flame")).toBeTruthy();
    expect(container.textContent).not.toContain("IS");
  });

  it("shows a person's own initials for an ordinary peer", () => {
    const { container } = renderRow(ORDINARY_PEER, "Ivan Smith");
    expect(container.querySelector("svg.lucide-flame")).toBeFalsy();
    expect(container.textContent).toContain("IS");
  });
});
