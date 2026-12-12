import { createPortal } from "react-dom";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InboxConversation } from "@/features/messaging/inbox/inboxReadModel";
import { MessagesInboxSections, type MessagesInboxSectionsProps } from "./MessagesInboxSections";

vi.mock("@/components/ContactClubButton", () => ({ ContactClubButton: () => null }));
vi.mock("@/components/competitions/ContactCompetitionAdminsButton", () => ({ ContactCompetitionAdminsList: () => null }));
vi.mock("@/components/chat/DiscoverGroupsList", () => ({ default: () => null }));
const ads = vi.hoisted(() => ({ native: false, kind: "sponsor" }));
vi.mock("@/components/ads/AdMobPrivacy", () => ({
  useAdMobPrivacy: () => ads.native ? { config: { mode: "test" } } : null,
}));
vi.mock("@/components/SponsorOrAdCarousel", () => ({
  SponsorOrAdCarousel: ({ nativeAdContainer, activeClubFilter }: {
    nativeAdContainer?: HTMLElement | null; activeClubFilter?: string | null;
  }) => {
    if (ads.kind === "sponsor") return <div data-testid="inbox-row">Placement</div>;
    if (nativeAdContainer === null) return null;
    const ad = <div data-testid="inbox-row" data-club={activeClubFilter}>Native ad</div>;
    return nativeAdContainer ? createPortal(ad, nativeAdContainer) : ad;
  },
}));

beforeEach(() => { ads.native = false; ads.kind = "sponsor"; });
afterEach(cleanup);

it.each([
  ["all", 0], ["all", 2], ["all", 4], ["groups", 0], ["groups", 2], ["teams", 1],
] as const)("shows one placement after the third conversation in %s with %i unread", (typeFilter, unreadCount) => {
  const props = inboxProps(typeFilter, unreadCount);
  render(<MessagesInboxSections {...props} />);
  expect(screen.getAllByTestId("inbox-row").map(row => row.textContent)).toEqual([
    "Conversation 1", "Conversation 2", "Conversation 3", "Placement",
    ...Array.from({ length: typeFilter === "groups" ? 4 : 2 }, (_, index) => `Conversation ${index + 4}`),
  ]);
});

function inboxProps(typeFilter: MessagesInboxSectionsProps["model"]["typeFilter"], unreadCount: number): MessagesInboxSectionsProps {
  const conversations: InboxConversation[] = Array.from({ length: typeFilter === "groups" ? 7 : 5 }, (_, index) => ({
    type: typeFilter === "groups" ? "group" : "team", id: String(index), key: `team-${index}`, name: `Conversation ${index + 1}`,
    link: `/messages/${index}`, lastActivity: "", unreadCount: Number(index < unreadCount), isMuted: false,
  }));
  const recent = conversations.slice(unreadCount);
  return {
    model: {
      searchQuery: "", typeFilter, isOnline: true, showSkeletonLoading: false,
      hasLocalFilter: false, localClubFilter: "all", showClubFilterDrawer: false,
      activeClubFilter: null, effectiveClubFilter: null, memberClubs: [], unreadItems: conversations.slice(0, unreadCount),
      recentItems: recent, visibleRecent: recent, hiddenOps: [], hasNoResults: false, hasNoMessages: false,
    },
    actions: { setSearchQuery: vi.fn(), setTypeFilter: vi.fn(), setLocalClubFilter: vi.fn(), setShowClubFilterDrawer: vi.fn(), setShowAllOps: vi.fn() },
    renderConversationCard: item => <div data-testid="inbox-row">{item.name}</div>,
  };
}

it.each(["all", "groups"] as const)("moves only the native ad earlier in the %s inbox", typeFilter => {
  ads.native = true;
  const props = inboxProps(typeFilter, 1);
  props.model.effectiveClubFilter = "selected-free-club";
  const { rerender } = render(<MessagesInboxSections {...props} />);
  const rows = () => screen.getAllByTestId("inbox-row").map(row => row.textContent);
  expect(rows().slice(0, 4)).toEqual(["Conversation 1", "Conversation 2", "Conversation 3", "Placement"]);

  ads.kind = "native";
  rerender(<MessagesInboxSections {...props} />);
  expect(rows().slice(0, 4)).toEqual(["Conversation 1", "Conversation 2", "Native ad", "Conversation 3"]);
  expect(screen.getByText("Native ad")).toHaveAttribute("data-club", "selected-free-club");

  rerender(<MessagesInboxSections {...props} model={{ ...props.model, searchQuery: "test" }} />);
  expect(screen.queryByText("Native ad")).not.toBeInTheDocument();
});
