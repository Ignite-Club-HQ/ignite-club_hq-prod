import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IcpInviteTermsGate } from "./IcpInviteTermsGate";

const mocks = vi.hoisted(() => ({
  provider: "icp",
  version: 20261221 as number | null,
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

function renderInvite() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <IcpInviteTermsGate><button type="button">Accept invitation</button></IcpInviteTermsGate>
    </QueryClientProvider>,
  );
}

async function reviewDocuments() {
  fireEvent.click(await screen.findByRole("link", { name: "Terms of Service" }));
  fireEvent.click(screen.getByRole("link", { name: "Privacy Policy" }));
  fireEvent.click(screen.getByRole("checkbox"));
  return screen.getByRole("button", { name: "Confirm and continue" });
}

describe("first-time ICP invitation terms", () => {
  beforeEach(() => {
    mocks.provider = "icp";
    mocks.version = 20261221;
    mocks.fetchVersion.mockReset().mockImplementation(async () => mocks.version);
    mocks.saveReceipt.mockReset().mockImplementation(async (_identity, version) => {
      mocks.version = null;
      return { termsVersion: version };
    });
  });

  it("makes both documents and an explicit confirmation precede the invitation", async () => {
    renderInvite();
    const button = await screen.findByRole("button", { name: "Confirm and continue" });
    expect(button).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Accept invitation" })).not.toBeInTheDocument();
    fireEvent.click(await reviewDocuments());
    expect(await screen.findByRole("button", { name: "Accept invitation" })).toBeEnabled();
    expect(mocks.saveReceipt).toHaveBeenCalledWith(expect.anything(), 20261221, expect.anything());
  });

  it("does not reuse confirmation for a different release", async () => {
    renderInvite();
    const button = await reviewDocuments();
    mocks.version = 20261222;
    fireEvent.click(button);
    expect(await screen.findByText(/version 2026-12-22/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirm and continue" })).toBeDisabled();
    expect(mocks.saveReceipt).not.toHaveBeenCalled();
  });

  it("shows the original invitation for a returning ICP account without writing a receipt", async () => {
    mocks.version = null;
    renderInvite();
    expect(await screen.findByRole("button", { name: "Accept invitation" })).toBeEnabled();
    expect(mocks.saveReceipt).not.toHaveBeenCalled();
  });

  it("does not query ICP or require terms for an email invite session", () => {
    mocks.provider = "email";
    renderInvite();
    expect(screen.getByRole("button", { name: "Accept invitation" })).toBeEnabled();
    expect(mocks.fetchVersion).not.toHaveBeenCalled();
  });
});
