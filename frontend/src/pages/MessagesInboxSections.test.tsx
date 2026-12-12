import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { InboxConversation } from "@/features/messaging/inbox/inboxReadModel";
import { MessagesInboxSections } from "./MessagesInboxSections";

vi.mock("@/components/ContactClubButton", () => ({ ContactClubButton: () => null }));
vi.mock("@/components/competitions/ContactCompetitionAdminsButton", () => ({ ContactCompetitionAdminsList: () => null }));
vi.mock("@/components/chat/DiscoverGroupsList", () => ({ default: () => null }));
vi.mock("@/components/SponsorOrAdCarousel", () => ({
  SponsorOrAdCarousel: () => <div data-testid="inbox-row">Placement</div>,
}));

afterEach(cleanup);

it.each([
  ["all", 0], ["all", 2], ["all", 4], ["groups", 0], ["groups", 2], ["teams", 1],
] as const)("shows one placement after the third conversation in %s with %i unread", (typeFilter, unreadCount) => {
  const conversations: InboxConversation[] = Array.from({ length: typeFilter === "groups" ? 7 : 5 }, (_, index) => ({
    type: typeFilter === "groups" ? "group" : "team", id: String(index), key: `team-${index}`, name: `Conversation ${index + 1}`,
    link: `/messages/${index}`, lastActivity: "", unreadCount: Number(index < unreadCount), isMuted: false,
  }));
  const recent = conversations.slice(unreadCount);
  render(<MessagesInboxSections
    model={{
      searchQuery: "", typeFilter, isOnline: true, showSkeletonLoading: false,
      hasLocalFilter: false, localClubFilter: "all", showClubFilterDrawer: false,
      activeClubFilter: null, effectiveClubFilter: null, memberClubs: [], unreadItems: conversations.slice(0, unreadCount),
      recentItems: recent, visibleRecent: recent, hiddenOps: [], hasNoResults: false, hasNoMessages: false,
    }}
    actions={{ setSearchQuery: vi.fn(), setTypeFilter: vi.fn(), setLocalClubFilter: vi.fn(), setShowClubFilterDrawer: vi.fn(), setShowAllOps: vi.fn() }}
    renderConversationCard={item => <div data-testid="inbox-row">{item.name}</div>}
  />);
  expect(screen.getAllByTestId("inbox-row").map(row => row.textContent)).toEqual([
    "Conversation 1", "Conversation 2", "Conversation 3", "Placement", ...conversations.slice(3).map(item => item.name),
  ]);
});
