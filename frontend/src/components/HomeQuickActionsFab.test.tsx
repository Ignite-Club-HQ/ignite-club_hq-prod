import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HomeQuickActionsFab } from "./HomeQuickActionsFab";

const { useIsMobile } = vi.hoisted(() => ({ useIsMobile: vi.fn(() => false) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile }));
afterEach(() => { useIsMobile.mockReturnValue(false); });

vi.mock("@/features/news/useClubNews", () => ({
  useNewsPublishableClubs: () => ({ data: [{ id: "club-1" }] }),
}));
vi.mock("@/components/news/ClubNewsComposer", () => ({
  default: ({ defaultClubId }: { defaultClubId: string }) => (
    <output data-testid="composer-club">{defaultClubId}</output>
  ),
}));

function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}

function setup() {
  const onInvite = vi.fn();
  const onJoinTeam = vi.fn();
  render(
    <MemoryRouter>
      <HomeQuickActionsFab
        hasTeams
        canCreateEvent
        canCreateTeam
        canAccessVault
        hasProContext
        activeClubFilter="club-1"
        onInvite={onInvite}
        onJoinTeam={onJoinTeam}
      />
      <Location />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Quick actions" }));
  return { onInvite, onJoinTeam };
}

describe("Home quick action handoffs", () => {
  it("uses readable action labels in the mobile drawer's scroll area", () => {
    useIsMobile.mockReturnValue(true);
    setup();

    const action = screen.getByRole("button", { name: "Join Team / Request Access" });
    const scroller = action.closest("[data-vaul-no-drag]");
    expect(action).toHaveClass("text-base");
    expect(scroller).toHaveClass("overflow-y-auto", "overscroll-contain");
    expect(screen.getByRole("dialog")).toHaveClass("overflow-hidden");
  });

  it.each([
    [process.env.IGNITE_TEST_BACKEND_MODE === "icp" ? "Post Photo" : "Post Photo/Video", "/media?upload=1"],
    ["New Event", "/events/new"],
  ])("preserves the %s destination and closes the menu", (label, destination) => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(screen.getByTestId("location").textContent).toBe(destination);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the existing team-access flow", () => {
    const { onJoinTeam } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Join Team / Request Access" }));
    expect(onJoinTeam).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the news composer for the selected club", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Create News Post" }));
    expect(screen.getByTestId("composer-club").textContent).toBe("club-1");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});