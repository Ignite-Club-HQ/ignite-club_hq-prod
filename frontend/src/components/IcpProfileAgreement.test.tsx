import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IcpProfileAgreement } from "./IcpProfileAgreement";

const mock = vi.hoisted(() => ({ readRelease: vi.fn() }));
vi.mock("@/live/legalTerms", () => ({ readIcpProfileLegalRelease: mock.readRelease }));
vi.mock("@/live/targetRegistry", () => ({
  getActiveIcpTarget: () => ({ host: "https://example.invalid", canisterIds: { identity_access: "identity", club_domain: "club" } }),
}));

afterEach(() => {
  cleanup();
  mock.readRelease.mockReset();
});

function setup(onContinue = vi.fn().mockResolvedValue({ error: null })) {
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><IcpProfileAgreement onContinue={onContinue} /></QueryClientProvider>);
  return onContinue;
}

describe("first step of ICP profile setup", () => {
  it("requires separate age and legal confirmations before continuing", async () => {
    mock.readRelease.mockResolvedValue({ release: "2026-12-21", version: 20261221 });
    const continueSetup = setup();
    const adult = screen.getByRole("checkbox", { name: "I am 18 or older" });
    const policies = await screen.findByRole("checkbox", { name: /terms of service.*privacy policy/i });
    const button = screen.getByRole("button", { name: "Continue" });

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(button).toBeDisabled();
    fireEvent.click(policies);
    expect(button).toBeDisabled();
    fireEvent.click(adult);
    expect(button).toBeEnabled();
    fireEvent.click(policies);
    expect(button).toBeDisabled();
    fireEvent.click(policies);
    fireEvent.click(button);
    await waitFor(() => expect(continueSetup).toHaveBeenCalledExactlyOnceWith("2026-12-21"));
  });

  it("requires the user to review a changed document release", async () => {
    mock.readRelease.mockResolvedValueOnce({ release: "2026-12-21", version: 20261221 })
      .mockResolvedValue({ release: "2026-12-22", version: 20261222 });
    const continueSetup = setup(vi.fn().mockResolvedValue({ error: new Error("The legal documents have changed.") }));
    fireEvent.click(screen.getByRole("checkbox", { name: "I am 18 or older" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /terms of service.*privacy policy/i }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await screen.findByText("Version 2026-12-22");
    expect(screen.getByRole("checkbox", { name: /terms of service.*privacy policy/i })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(continueSetup).toHaveBeenCalledTimes(1);
  });
});
