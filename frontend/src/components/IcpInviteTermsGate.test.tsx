import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IcpInviteTermsGate } from "./IcpInviteTermsGate";

const mocks = vi.hoisted(() => ({
  provider: "icp",
  fetchVersion: vi.fn(),
  saveReceipt: vi.fn(),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "signed-account", app_metadata: { provider: mocks.provider } } }),
}));
vi.mock("@/live/targetRegistry", () => ({
  getActiveIcpTarget: () => ({
    networkKind: "cloud_engine", host: "https://example.invalid",
    canisterIds: { identity_access: "identity", club_domain: "club" },
  }),
}));
vi.mock("@/live/internetIdentityAuth", () => ({
  getCurrentInternetIdentity: async () => ({ getPrincipal: () => ({ toText: () => "signed-account" }) }),
}));
vi.mock("@/live/legalTerms", () => ({
  fetchInitialInviteTermsVersion: mocks.fetchVersion,
  setIcpTermsAcceptance: mocks.saveReceipt,
}));

function ProfileSetup() {
  const { state } = useLocation();
  return <h1>Complete Your Profile for {state?.icpInviteReturn}</h1>;
}

function renderInvite(path = "/join-club/pinv-example") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/complete-profile" element={<ProfileSetup />} />
          <Route path="*" element={
            <IcpInviteTermsGate><button type="button">Accept invitation</button></IcpInviteTermsGate>
          } />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ICP invitation profile handoff", () => {
  beforeEach(() => {
    mocks.provider = "icp";
    mocks.fetchVersion.mockReset().mockResolvedValue(20261221);
    mocks.saveReceipt.mockReset();
  });

  it.each([
    "/join-club/pinv-example",
    "/join/p/pinv-example",
    "/join/example-team-token",
  ])("sends a first-time account back to profile setup with its return path %s", async (path) => {
    renderInvite(path);
    expect(await screen.findByRole("heading", { name: `Complete Your Profile for ${path}` })).toBeVisible();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept invitation" })).not.toBeInTheDocument();
    expect(mocks.saveReceipt).not.toHaveBeenCalled();
  });

  it("opens the invitation directly when the account has no pending requirement", async () => {
    mocks.fetchVersion.mockResolvedValue(null);
    renderInvite();
    expect(await screen.findByRole("button", { name: "Accept invitation" })).toBeEnabled();
    expect(mocks.saveReceipt).not.toHaveBeenCalled();
  });

  it("keeps acceptance unavailable when the receipt check fails", async () => {
    mocks.fetchVersion.mockRejectedValue(new Error("Unavailable"));
    renderInvite();
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't check your invitation");
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Accept invitation" })).not.toBeInTheDocument();
  });

  it("does not query ICP for an email invite session", () => {
    mocks.provider = "email";
    renderInvite();
    expect(screen.getByRole("button", { name: "Accept invitation" })).toBeEnabled();
    expect(mocks.fetchVersion).not.toHaveBeenCalled();
  });
});
