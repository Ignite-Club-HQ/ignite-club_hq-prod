import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import LeaderboardPage from "./LeaderboardPage";

const reads = vi.hoisted(() => ({ leaderboard: vi.fn(), clubs: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "viewer" } }) }));
vi.mock("@/hooks/useClubTheme", () => ({ useClubTheme: () => ({ activeClubFilter: "club" }) }));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: () => true }));
vi.mock("@/lab/localRuntimeMode", () => ({ resolveLocalAuthMode: () => false }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: async (_feature: string, p: { icp: (ctx: unknown) => unknown }) => p.icp({}),
}));
vi.mock("@/live/crossGroupClubs", () => ({
  listMyClubsAcrossGroups: reads.clubs,
  completeClubRows: ({ failed, values }: { failed: number; values: unknown[] }) => {
    if (failed) throw new Error("Some clubs could not be loaded");
    return values;
  },
}));
vi.mock("@/live/features/points", () => ({
  getLiveLeaderboard: reads.leaderboard,
}));
vi.mock("@/live/features/club", () => ({ listLiveTeams: vi.fn().mockResolvedValue([]) }));
vi.mock("@/live/features/identityAccessClient", () => ({ listLiveProfilesByIds: vi.fn().mockResolvedValue([]) }));

function openLeaderboard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><LeaderboardPage /></MemoryRouter></QueryClientProvider>);
}

describe("ICP leaderboard load states", () => {
  it("renders a retry when standings fail and omits the empty message", async () => {
    reads.clubs.mockResolvedValue({ values: [{ id: "club", name: "Club" }], failed: 0 });
    reads.leaderboard.mockRejectedValue(new Error("ICP read unavailable"));
    openLeaderboard();
    expect(await screen.findByRole("alert")).toHaveTextContent("The leaderboard could not be loaded.");
    expect(screen.queryByText(/No points earned/)).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("shows the actual off-page rank with a successful zero balance", async () => {
    reads.clubs.mockResolvedValue({ values: [{ id: "club", name: "Club" }], failed: 0 });
    reads.leaderboard.mockResolvedValue([
      { subject_id: "first", points: 10, rank: 1n, hidden: false },
      { subject_id: "viewer", points: 0, rank: 71n, hidden: false },
    ]);
    openLeaderboard();
    expect(await screen.findByText("#71")).toBeInTheDocument();
    expect(screen.getByText("0")).toBeInTheDocument();
  });
});
