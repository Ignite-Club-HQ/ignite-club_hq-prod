import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { HomeDashboardOverview } from "./HomeDashboardOverview";

vi.mock("./HomeClubWelcome", async () => {
  const { HomeWelcomeSection } = await import("./HomeWelcomeSection");
  return { HomeClubWelcome: HomeWelcomeSection };
});

vi.mock("@/components/HomeQuickActionsFab", () => ({
  HomeQuickActionsFab: () => <div>Mobile quick actions</div>,
}));
vi.mock("./DesktopActionBar", () => ({
  DesktopActionBar: () => <div>Desktop quick actions</div>,
}));
vi.mock("./HomeWelcomeGetStarted", () => ({
  HomeWelcomeGetStarted: ({ onFindOrJoin }: { onFindOrJoin: () => void }) => (
    <button onClick={onFindOrJoin}>Find or join</button>
  ),
}));
vi.mock("@/components/NextUpCarousel", () => ({
  NextUpCarousel: ({
    onReadyChange,
  }: {
    onReadyChange: (ready: boolean) => void;
  }) => <button onClick={() => onReadyChange(true)}>Next Up</button>,
}));
vi.mock("@/components/MyTeamsPremiumCarousel", () => ({
  MyTeamsPremiumCarousel: ({
    onReadyChange,
  }: {
    onReadyChange: (ready: boolean) => void;
  }) => <button onClick={() => onReadyChange(true)}>My Teams</button>,
}));
vi.mock("./ClubNewsSection", () => ({ default: () => null }));
vi.mock("./ClubLinksSection", () => ({ default: () => null }));
vi.mock("./HomeLoadingSkeletons", () => ({
  HomeInitialSkeleton: () => <div>Dashboard loading</div>,
  HomeMyTeamsSkeleton: () => null,
}));
vi.mock("./HomePitchBoardRuntime", () => ({
  HomeGameTimerRuntime: () => null,
}));
vi.mock("@/components/MiniLeagueGameWidgets", () => ({
  MiniLeagueGameWidgets: () => null,
}));
vi.mock("@/components/LazyMount", () => ({
  LazyMount: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/UpcomingClassesWidget", () => ({
  UpcomingClassesWidget: () => null,
}));
vi.mock("@/components/ContactClubButton", () => ({
  ContactClubButton: () => null,
}));
vi.mock("@/components/competitions/ContactCompetitionAdminsButton", () => ({
  ContactCompetitionAdminsList: () => null,
  ContactCompetitionAdminsButton: () => null,
}));

function renderOverview(
  overrides: Partial<Parameters<typeof HomeDashboardOverview>[0]> = {},
) {
  const props: Parameters<typeof HomeDashboardOverview>[0] = {
    firstName: "Alex",
    email: "alex@example.test",
    activeClubName: "Ignite FC",
    activeClubFilter: "club-1",
    isNewUserEmptyState: false,
    userRoles: [{ role: "club_admin", club_id: "club-1", team_id: "team-1" }],
    canAccessVault: true,
    isAppAdmin: false,
    hasProContext: true,
    showContent: true,
    events: [],
    eventsLoading: false,
    onNextUpReadyChange: vi.fn(),
    onMyTeamsReadyChange: vi.fn(),
    onInvite: vi.fn(),
    onJoinTeam: vi.fn(),
    onOpenVault: vi.fn(),
    editableTeams: [],
    readOnlyTeams: [],
    onOpenPitchBoard: vi.fn(),
    userId: undefined,
    onAccountRecovered: vi.fn(),
    memberInviteOpen: false,
    onMemberInviteOpenChange: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<MemoryRouter><HomeDashboardOverview {...props} /></MemoryRouter>) };
}

describe("HomeDashboardOverview", () => {
  it("shows dashboard actions for an established user", () => {
    renderOverview();
    expect(screen.getByText("Mobile quick actions")).toBeInTheDocument();
    expect(screen.getByText("Desktop quick actions")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Find or join" })).not.toBeInTheDocument();
  });

  it("shows onboarding instead of quick actions for a new user", () => {
    const { props } = renderOverview({ isNewUserEmptyState: true });
    fireEvent.click(screen.getByRole("button", { name: "Find or join" }));
    expect(props.onJoinTeam).toHaveBeenCalledOnce();
    expect(screen.queryByText("Desktop quick actions")).not.toBeInTheDocument();
  });

  it("leaves Club Files to the Club page", () => {
    renderOverview();
    expect(screen.queryByRole("button", { name: "Open club files" })).not.toBeInTheDocument();
  });

  it("offers View club only when an individual club is selected", () => {
    renderOverview({ activeClubFilter: null, activeClubName: null });
    expect(screen.queryByRole("link", { name: /View club/ })).not.toBeInTheDocument();
  });

  it("links View club to the selected club page", () => {
    renderOverview({ activeClubFilter: "club-1", activeClubName: "Basket Range" });
    expect(screen.getByRole("link", { name: /View club/ }).getAttribute("href")).toBe("/clubs/club-1");
  });

  it("greets with the first name once known", () => {
    renderOverview({ firstName: "Alex" });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Welcome, Alex");
  });

  it("keeps the welcome message and the selected club name in the welcome panel", () => {
    renderOverview({ firstName: "Alex", activeClubName: "Basket Range" });
    expect(screen.getByText("Here's what's coming up")).toBeInTheDocument();
    expect(screen.getByText("Basket Range")).toBeInTheDocument();
  });

  it("shows the welcome message without a club name on My Ignite", () => {
    renderOverview({ firstName: "Alex", activeClubFilter: null, activeClubName: null });
    expect(screen.getByText("Here's what's coming up")).toBeInTheDocument();
    expect(screen.queryByText("Basket Range")).not.toBeInTheDocument();
  });

  it("omits the name from the greeting while the encrypted name is still unlocking", () => {
    renderOverview({ firstName: "" });
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toContain("Welcome");
    expect(heading.textContent).not.toContain("Welcome,");
    expect(heading.textContent).not.toContain("…");
  });

  it("keeps the loading skeleton until child content is ready", () => {
    const { props } = renderOverview({ showContent: false });
    expect(screen.getByText("Dashboard loading")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Next Up"));
    fireEvent.click(screen.getByText("My Teams"));
    expect(props.onNextUpReadyChange).toHaveBeenCalledWith(true);
    expect(props.onMyTeamsReadyChange).toHaveBeenCalledWith(true);
  });

  it("places the native ad anchor between Next Up and My Teams after Home is ready", async () => {
    const homeAdContainerRef = vi.fn();
    renderOverview({ homeAdContainerRef });
    const anchor = homeAdContainerRef.mock.calls[0][0];
    expect(anchor.previousElementSibling).toBe(screen.getByText("Next Up"));
    expect(anchor.nextElementSibling).toBe(await screen.findByText("My Teams"));
    expect(anchor).toHaveClass("empty:hidden");
  });
});
