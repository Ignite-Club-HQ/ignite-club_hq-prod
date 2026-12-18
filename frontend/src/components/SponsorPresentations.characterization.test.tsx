import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queryConfigs: [] as any[],
  queryData: new Map<string, unknown>(),
  sponsorTrackView: vi.fn(),
  sponsorTrackClick: vi.fn(),
  adTrackView: vi.fn(),
  adTrackClick: vi.fn(),
  safeOpenUrl: vi.fn(),
  openAdLink: vi.fn(),
  writeStripHint: vi.fn(),
  writeHomeSponsorHint: vi.fn(),
  chatThreadMode: null as null | "off" | "sponsor-fallback" | "independent",
}));

vi.mock("@tanstack/react-query", async importOriginal => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    keepPreviousData: actual.keepPreviousData,
    useQuery: (config: any) => {
      mocks.queryConfigs.push(config);
      const key = config.queryKey?.join(":");
      return {
        data: mocks.queryData.get(mocks.queryData.has(key) ? key : config.queryKey?.[0]),
        isSuccess: true,
        isLoading: false,
        isFetching: false,
      };
    },
  };
});
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "user-1" }, initialized: true }) }));
vi.mock("@/hooks/useSponsorAnalytics", () => ({
  useSponsorAnalytics: () => ({
    trackView: mocks.sponsorTrackView,
    trackClick: mocks.sponsorTrackClick,
  }),
}));
vi.mock("@/hooks/useAdAnalytics", () => ({
  useAdAnalytics: () => ({
    trackView: mocks.adTrackView,
    trackClick: mocks.adTrackClick,
  }),
}));
vi.mock("@/lib/safeOpenUrl", () => ({ safeOpenUrl: mocks.safeOpenUrl }));
vi.mock("@/lib/adLinkNavigation", () => ({ openAdLink: mocks.openAdLink }));
vi.mock("@/lib/stripContentHint", () => ({
  readStripHint: () => true,
  readAnyStripHint: () => true,
  writeStripHint: mocks.writeStripHint,
}));
vi.mock("@/lib/homeSponsorHint", () => ({ writeHomeSponsorHint: mocks.writeHomeSponsorHint }));
vi.mock("@/components/ads/useAdPlacementAccess", () => ({
  useAdPlacementAccess: (account: string | undefined, clubId: string | null = null, teamId: string | null = null, enabled = true) => {
    mocks.queryConfigs.push({ queryKey: ["ad-placement-access", account, clubId, teamId] });
    if (!enabled) return undefined;
    return clubId ? mocks.queryData.get("ad-placement-access")
      : (mocks.queryData.get("combined-ad-placement-access") ?? mocks.queryData.get("ad-placement-access"));
  },
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("embla-carousel-react", () => ({ default: () => [vi.fn(), undefined] }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
}));
vi.mock("@/components/ui/avatar", () => ({
  Avatar: ({ children, ...props }: any) => <div {...props}>{children}</div>,
  AvatarImage: (props: any) => <img {...props} />,
  AvatarFallback: ({ children, ...props }: any) => <span {...props}>{children}</span>,
}));
vi.mock("@/components/PrimarySponsorDisplay", () => ({
  PrimarySponsorDisplay: ({ sponsorId, context, entityName }: any) => (
    <div data-testid={`primary-sponsor-${context}`}>
      {sponsorId}:{entityName}
    </div>
  ),
}));
vi.mock("@/components/AppAdCarousel", () => ({ AppAdCarousel: () => <div>App ads</div> }));
vi.mock("@/components/ads/AdMobPrivacy", () => ({
  useCommercialPrivacy: () => null,
  useAdMobPrivacy: () => mocks.chatThreadMode && { config: { mode: "test", chatThreadMode: mocks.chatThreadMode } },
}));
vi.mock("@/components/ads/AdMobPlacement", () => ({
  AdMobPlacement: ({ placement, clubId }: { placement: string; clubId: string }) => (
    <div>{placement} AdMob slot for {clubId}</div>
  ),
}));

import { ClubSponsorSection } from "./ClubSponsorSection";
import { MessagesSponsorCarousel } from "./MessagesSponsorCarousel";
import { MultiClubSponsorCarousel } from "./MultiClubSponsorCarousel";
import { SponsorOrAdCarousel } from "./SponsorOrAdCarousel";
import { ChatThreadSponsorStrip } from "./chat/ChatThreadSponsorStrip";
import { EventsHeaderSponsorStrip } from "./events/EventsHeaderSponsorStrip";
import { MediaHeaderSponsorStrip } from "./media/MediaHeaderSponsorStrip";

const sponsor = {
  id: "sponsor-1",
  name: "Acme Sports",
  logo_url: null,
  website_url: "https://acme.invalid",
  tier: "gold" as const,
};
const carouselItem = {
  id: "club-1-sponsor-1",
  sponsorId: sponsor.id,
  entityName: "Riverside",
};

function seed(...entries: Array<[string, unknown]>) {
  mocks.queryData = new Map(entries);
}

function queryKeys() {
  return mocks.queryConfigs.map(config => config.queryKey);
}

describe("sponsor presentation characterization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queryConfigs = [];
    mocks.chatThreadMode = null;
    seed();
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps event, media, and chat compact strips independently gated while preserving tracking contexts and placement", () => {
    seed(
      ["events-header-strip-resolve", { clubId: "club-1" }],
      ["ad-placement-access", "pro"],
      ["events-header-sponsors", [sponsor]],
      ["media-header-sponsors-enabled", { media_header_sponsors_enabled: true }],
      ["media-header-sponsors", [sponsor]],
      ["club-chat-thread-ads-enabled", { chat_thread_ads_enabled: true }],
      ["app-ad-settings", { is_enabled: true }],
      ["chat-thread-strip-sponsors", [sponsor]],
    );

    const { unmount: unmountEvents } = render(<EventsHeaderSponsorStrip activeClubFilter="club-1" />);
    fireEvent.click(screen.getByRole("button", { name: /acme sports/i }));
    expect(mocks.sponsorTrackClick).toHaveBeenLastCalledWith("sponsor-1", "event_page", "club-1");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss club sponsor" }));
    expect(screen.queryByText("Acme Sports")).not.toBeInTheDocument();
    unmountEvents();

    render(<MediaHeaderSponsorStrip clubId="club-1" />);
    fireEvent.click(screen.getByRole("button", { name: /acme sports/i }));
    expect(mocks.sponsorTrackClick).toHaveBeenLastCalledWith("sponsor-1", "media_header_page", "club-1");
    cleanup();

    const { container } = render(<ChatThreadSponsorStrip clubId="club-1" />);
    fireEvent.click(screen.getByRole("button", { name: /acme sports/i }));
    expect(mocks.sponsorTrackClick).toHaveBeenLastCalledWith("sponsor-1", "chat_thread_page", "club-1");
    expect(container.querySelector(".border-b")).toBeInTheDocument();
    expect(queryKeys()).toEqual(expect.arrayContaining([
      ["events-header-strip-resolve", "club-1", "user-1"],
      ["media-header-sponsors-enabled", "club-1"],
      ["club-chat-thread-ads-enabled", "club-1"],
    ]));
  });

  it("preserves the distinct full-carousel scopes, contexts, and placement spacing", () => {
    seed(
      ["club-section-sponsors", [carouselItem]],
      ["messages-all-sponsors", [carouselItem]],
      ["user-all-sponsors", [carouselItem]],
    );

    const club = render(<ClubSponsorSection clubId="club-1" />);
    expect(screen.getByTestId("primary-sponsor-home_page")).toHaveTextContent("sponsor-1:Riverside");
    expect(club.container.querySelector("section")).toHaveClass("space-y-3");
    expect(mocks.writeHomeSponsorHint).toHaveBeenCalledWith("user-1", "club-1", "has");
    cleanup();

    const messages = render(<MessagesSponsorCarousel activeClubFilter="club-1" />);
    expect(screen.getByTestId("primary-sponsor-messages_inbox_page")).toHaveTextContent("sponsor-1:Riverside");
    expect(messages.container.querySelector("section")).toHaveClass("mt-6");
    cleanup();

    render(<MultiClubSponsorCarousel />);
    expect(screen.getByTestId("primary-sponsor-home_page")).toHaveTextContent("sponsor-1:Riverside");
    expect(mocks.writeHomeSponsorHint).toHaveBeenLastCalledWith("user-1", null, "has");
    expect(queryKeys()).toEqual(expect.arrayContaining([
      ["club-section-sponsors", "club-1", "user-1"],
      ["messages-all-sponsors", "user-1", "club-1"],
      ["user-all-sponsors", "user-1"],
    ]));
  });

  it("keeps Pro sponsor routing in the sponsor-or-ad router", () => {
    seed(
      ["ad-placement-access", "pro"],
      ["messages-all-sponsors", [carouselItem]],
    );

    render(<SponsorOrAdCarousel location="messages" activeClubFilter="club-1" />);

    expect(screen.getByTestId("primary-sponsor-messages_inbox_page")).toBeInTheDocument();
    expect(queryKeys()).toEqual(expect.arrayContaining([
      ["ad-placement-access", "user-1", "club-1", null],
      ["messages-all-sponsors", "user-1", "club-1"],
    ]));
  });

  it("leaves Pro slots empty when there are no sponsors", () => {
    seed(["ad-placement-access", "pro"], ["messages-all-sponsors", []], ["app-ad-settings", { is_enabled: true }]);
    const { container } = render(
      <>
        <SponsorOrAdCarousel location="home" activeClubFilter="club-1" />
        <SponsorOrAdCarousel location="messages" activeClubFilter="club-1" />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders existing house ads only for the resolved enabled Free tier", () => {
    const { rerender, container } = render(<SponsorOrAdCarousel location="home" activeClubFilter="club-1" />);
    expect(screen.queryByText("App ads")).not.toBeInTheDocument();
    expect(container.firstChild).toHaveAttribute("aria-hidden", "true");

    seed(["ad-placement-access", "free"],
      ["app-ad-settings", { is_enabled: true }]);
    rerender(<SponsorOrAdCarousel location="home" activeClubFilter="club-1" />);
    expect(screen.getByText("App ads")).toBeInTheDocument();

    seed(["ad-placement-access", "free"],
      ["app-ad-settings", { is_enabled: false }]);
    rerender(<SponsorOrAdCarousel location="home" activeClubFilter="club-1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("attributes displayed house ads to their own placement and ignores cached ads after a placement is disabled", () => {
    const ad = { id: "ad-1", name: "Club equipment", headline: "Club equipment", ad_type: "logo_text", link_url: "https://example.invalid" };
    const placements = (
      <>
        <ChatThreadSponsorStrip clubId="club-1" />
        <MediaHeaderSponsorStrip clubId="club-1" />
      </>
    );
    const queries: Array<[string, unknown]> = [
      ["ad-placement-access", "free"],
      ["club-chat-thread-ads-enabled", { chat_thread_ads_enabled: true }],
      ["chat-thread-strip-app-ads", [ad]],
      ["media-header-app-ads", [ad]],
    ];

    seed(...queries, ["app-ad-settings", { is_enabled: true }]);
    const { rerender } = render(placements);
    expect(mocks.adTrackView.mock.calls).toEqual([["ad-1", "chat_thread_page"], ["ad-1", "media_header_page"]]);
    for (const item of screen.getAllByRole("button", { name: /club equipment/i })) fireEvent.click(item);
    expect(mocks.adTrackClick.mock.calls).toEqual([["ad-1", "chat_thread_page"], ["ad-1", "media_header_page"]]);

    vi.clearAllMocks();
    seed(...queries, ["app-ad-settings", { is_enabled: false }]);
    rerender(<><ChatThreadSponsorStrip clubId="club-1" /><MediaHeaderSponsorStrip clubId="club-1" /></>);
    expect(screen.queryByText("Club equipment")).not.toBeInTheDocument();
    expect(mocks.adTrackView).not.toHaveBeenCalled();
  });

  it("offers independent AdMob only for a club-scoped slot after the house ad decision", () => {
    const slot = "chat-thread AdMob slot for club-1";
    const strip = <ChatThreadSponsorStrip clubId="club-1" />;
    mocks.chatThreadMode = "independent";
    const { rerender } = render(strip);
    expect(screen.queryByText(slot)).not.toBeInTheDocument();

    seed(["club-chat-thread-ads-enabled", { chat_thread_ads_enabled: false }]);
    rerender(<ChatThreadSponsorStrip clubId="club-1" />);
    expect(screen.queryByText(slot)).not.toBeInTheDocument();

    seed(["club-chat-thread-ads-enabled", { chat_thread_ads_enabled: false }], ["ad-placement-access", "free"]);
    rerender(<ChatThreadSponsorStrip clubId="club-1" />);
    expect(screen.getByText(slot)).toBeInTheDocument();

    seed(["club-chat-thread-ads-enabled", { chat_thread_ads_enabled: false }], ["ad-placement-access", "free"],
      ["app-ad-settings", { is_enabled: false }]);
    rerender(<ChatThreadSponsorStrip clubId="club-1" />);
    expect(screen.queryByText(slot)).not.toBeInTheDocument();

    rerender(<ChatThreadSponsorStrip clubId={null} />);
    expect(screen.queryByText(/AdMob slot/)).not.toBeInTheDocument();

    mocks.chatThreadMode = "sponsor-fallback";
    rerender(<ChatThreadSponsorStrip clubId="club-1" />);
    expect(screen.queryByText(slot)).not.toBeInTheDocument();

    seed(["club-chat-thread-ads-enabled", { chat_thread_ads_enabled: true }],
      ["app-ad-settings", { is_enabled: true }], ["ad-placement-access", "free"]);
    rerender(<ChatThreadSponsorStrip clubId="club-1" />);
    expect(screen.getByText(slot)).toBeInTheDocument();

    mocks.chatThreadMode = "off";
    rerender(<ChatThreadSponsorStrip clubId="club-1" />);
    expect(screen.queryByText(slot)).not.toBeInTheDocument();

    mocks.chatThreadMode = "independent";
    seed(["club-chat-thread-ads-enabled", { chat_thread_ads_enabled: true }],
      ["app-ad-settings", { is_enabled: true }], ["ad-placement-access", "free"],
      ["chat-thread-strip-app-ads", [{ id: "ad-1", name: "Club equipment", headline: "Club equipment", ad_type: "logo_text", link_url: "https://example.invalid" }]]);
    rerender(<ChatThreadSponsorStrip clubId="club-1" />);
    expect(screen.getByRole("button", { name: /club equipment/i })).toBeInTheDocument();
    expect(screen.queryByText(slot)).not.toBeInTheDocument();
  });

  it("keeps cached Ignite ads out of every sponsor strip in paid and unresolved scopes", () => {
    const ad = { id: "cached-ad", name: "Cached advert", ad_type: "logo_text", link_url: "https://example.invalid" };
    const adData: Array<[string, unknown]> = [
      ["events-header-strip-resolve", { clubId: "club-1" }],
      ["club-chat-thread-ads-enabled", { chat_thread_ads_enabled: true }],
      ["app-ad-settings", { is_enabled: true }],
      ["events-header-app-ads", [ad]], ["media-header-app-ads", [ad]], ["chat-thread-strip-app-ads", [ad]],
    ];
    const strips = () => (
      <>
        <EventsHeaderSponsorStrip activeClubFilter="club-1" />
        <EventsHeaderSponsorStrip activeClubFilter="club-1" detail teamId="team-pro" />
        <MediaHeaderSponsorStrip clubId="club-1" teamId="team-pro" />
        <ChatThreadSponsorStrip clubId="club-1" teamId="team-pro" />
      </>
    );
    seed(...adData, ["ad-placement-access", "free"]);
    const { rerender } = render(strips());
    expect(screen.getAllByText("Cached advert")).toHaveLength(4);
    for (const access of ["pro", "blocked", undefined]) {
      seed(...adData, ["ad-placement-access", access]);
      rerender(strips());
      expect(screen.queryAllByText("Cached advert")).toHaveLength(0);
      expect(screen.queryByText(/AdMob slot/)).not.toBeInTheDocument();
    }
    expect(queryKeys()).toContainEqual(["ad-placement-access", "user-1", "club-1", "team-pro"]);
  });

  it("offers native media and event detail inventory to Free clubs when no placement override exists", () => {
    mocks.chatThreadMode = "independent";
    const strips = () => (
      <>
        <EventsHeaderSponsorStrip activeClubFilter="club-1" detail />
        <MediaHeaderSponsorStrip clubId="club-1" />
      </>
    );
    const scope: [string, unknown] = ["events-header-strip-resolve", { clubId: null }];
    seed(scope, ["ad-placement-access", "free"], ["app-ad-settings", null]);
    const { rerender } = render(strips());
    expect(queryKeys()).toContainEqual(["app-ad-settings", "event-detail"]);
    expect(screen.getByText("event-detail AdMob slot for club-1")).toBeInTheDocument();
    expect(screen.getByText("media-header AdMob slot for club-1")).toBeInTheDocument();

    seed(scope, ["ad-placement-access", "free"], ["app-ad-settings", { is_enabled: false }]);
    rerender(strips());
    expect(screen.queryByText(/AdMob slot/)).not.toBeInTheDocument();

    seed(scope, ["ad-placement-access", "pro"], ["app-ad-settings", null]);
    rerender(strips());
    expect(screen.queryByText(/AdMob slot/)).not.toBeInTheDocument();
  });

  it("does not use an opted-in Free club for commercial ads in a mixed Schedule", () => {
    seed(
      ["events-header-strip-resolve", { clubId: "club-1" }],
      ["ad-placement-access", "free"], ["combined-ad-placement-access", "pro"],
      ["app-ad-settings", { is_enabled: true }],
      ["events-header-app-ads", [{ id: "ad", name: "Schedule ad", link_url: "https://example.invalid" }]],
    );
    render(<EventsHeaderSponsorStrip activeClubFilter={null} />);
    expect(screen.queryByText("Schedule ad")).not.toBeInTheDocument();
    expect(screen.queryByText(/AdMob slot/)).not.toBeInTheDocument();
  });

  it("fills the enabled Events header in Free contexts without requiring the club sponsor toggle", () => {
    mocks.chatThreadMode = "independent";
    const settings: Array<[string, unknown]> = [
      ["events-header-strip-resolve", { clubId: null }],
      ["app-ad-settings", { is_enabled: true }],
      ["app-ad-settings:event-detail", { is_enabled: false }],
    ];
    const slot = /events AdMob slot/;
    seed(...settings, ["ad-placement-access", "free"]);
    const { rerender } = render(<EventsHeaderSponsorStrip activeClubFilter="club-1" teamId="team-1" />);
    expect(screen.getByText(slot)).toBeInTheDocument();
    expect(queryKeys()).toContainEqual(["ad-placement-access", "user-1", "club-1", "team-1"]);
    rerender(<EventsHeaderSponsorStrip activeClubFilter={null} />);
    expect(screen.getByText(slot)).toBeInTheDocument();
    rerender(<EventsHeaderSponsorStrip activeClubFilter="club-1" detail />);
    expect(screen.queryByText(/AdMob slot/)).not.toBeInTheDocument();

    seed(...settings, ["ad-placement-access", "free"], ["combined-ad-placement-access", "pro"]);
    rerender(<EventsHeaderSponsorStrip activeClubFilter={null} />);
    expect(screen.queryByText(slot)).not.toBeInTheDocument();

    seed(...settings, ["ad-placement-access", "free"], ["app-ad-settings", { is_enabled: false }]);
    rerender(<EventsHeaderSponsorStrip activeClubFilter="club-1" />);
    expect(screen.queryByText(slot)).not.toBeInTheDocument();
  });
});
