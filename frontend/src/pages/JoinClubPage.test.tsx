import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import JoinClubPage from "./JoinClubPage";

const invite = "pinv-0123456789abcdef0123456789abcdef";
const mocks = vi.hoisted(() => ({
  user: { id: "synthetic-icp-user", app_metadata: { provider: "icp" } },
  profile: null as { display_name: string } | null,
  profileLoading: false,
  profileError: false,
  refreshProfile: vi.fn(),
  accept: vi.fn(),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: mocks.user,
    profile: mocks.profile,
    profileLoading: mocks.profileLoading,
    profileError: mocks.profileError,
    refreshProfile: mocks.refreshProfile,
  }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/live/authBackendMode", () => ({ resolveAuthBackend: () => "icp" }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: async (_: unknown, handler: { icp: (context: unknown) => unknown }) => handler.icp({}),
}));
vi.mock("@/live/features/membership", () => ({ acceptLiveMembershipPendingInvite: mocks.accept }));
vi.mock("@/live/features/club", () => ({
  getLivePendingInvite: async () => ({ club_id: "synthetic-club" }),
  getLiveClubProfile: async () => [{ name: "Synthetic club" }],
}));
vi.mock("@/lib/profileCache", () => ({ selectCachedProfileById: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lab/localRuntimeMode", () => ({ resolveLocalAuthMode: () => false }));
vi.mock("@/lab/fixtureDataLayer", () => ({ getLocalLabProfile: vi.fn() }));
vi.mock("@/lib/legacyClubInvite", () => ({ acceptLegacyClubInvite: vi.fn() }));
vi.mock("@/components/AppStoreDownloadGuide", () => ({ AppStoreDownloadGuide: () => null }));
vi.mock("@/components/InviteFlowProgress", () => ({
  getInviteFlowContext: () => null,
  setInviteFlowContext: vi.fn(),
  clearInviteFlowContext: vi.fn(),
}));

function renderInvite() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/join-club/${invite}`]}>
        <Routes>
          <Route path="/join-club/:token" element={<JoinClubPage />} />
          <Route path="/complete-profile" element={<h1>Profile setup</h1>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ICP club invite after the receipt", () => {
  beforeEach(() => {
    sessionStorage.clear();
    mocks.profile = null;
    mocks.profileLoading = false;
    mocks.profileError = false;
    mocks.refreshProfile.mockReset();
    mocks.accept.mockReset().mockResolvedValue({ club_id: "synthetic-club", role: [] });
  });

  it("uses the completed signed-in profile and accepts the invite", async () => {
    mocks.profile = { display_name: "Synthetic member" };
    renderInvite();
    fireEvent.click(screen.getByRole("button", { name: "Accept Invite" }));
    expect(await screen.findByRole("heading", { name: "You've joined!" })).toBeVisible();
    expect(mocks.accept).toHaveBeenCalledExactlyOnceWith({}, invite);
  });

  it("keeps the link for a first-time member who still needs profile setup", () => {
    renderInvite();
    fireEvent.click(screen.getByRole("button", { name: "Accept Invite" }));
    expect(screen.getByRole("heading", { name: "Profile setup" })).toBeVisible();
    expect(sessionStorage.getItem("redirectAfterAuth")).toBe(`/join-club/${invite}`);
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it("waits for the ICP profile before accepting the invite", () => {
    mocks.profileLoading = true;
    renderInvite();
    expect(screen.getByRole("button", { name: "Checking profile…" })).toBeDisabled();
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it("retries an unavailable profile without redirecting to setup", () => {
    mocks.profileError = true;
    renderInvite();
    fireEvent.click(screen.getByRole("button", { name: "Retry profile check" }));
    expect(mocks.refreshProfile).toHaveBeenCalledOnce();
    expect(mocks.accept).not.toHaveBeenCalled();
  });
});
