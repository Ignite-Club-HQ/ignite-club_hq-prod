import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BUILT_IN_COUNTRY_AVAILABILITY, type CountryAvailabilityConfig, type RegistrationDecision } from "@/lib/countryAvailability";

const backend = vi.hoisted(() => ({
  config: null as unknown,
  fails: false,
  decision: "blocked" as string,
  known: null as string | null,
  interest: vi.fn(async (_: unknown) => undefined),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "aaaaa-aa" } }) }));
vi.mock("@/live/userCountry", () => ({ getCurrentCountry: () => ({ country: backend.known, source: backend.known ? "profile" : "unknown" }) }));
vi.mock("@/live/countryAvailabilityService", () => ({
  readCountryAvailability: async () => { if (backend.fails) throw new Error("offline"); return backend.config as CountryAvailabilityConfig; },
  checkClubRegistration: async () => backend.decision as RegistrationDecision,
}));
vi.mock("@/live/publicCountryInterest", () => ({ registerCountryInterest: (value: unknown) => backend.interest(value) }));

import { ClubCountryStep } from "./ClubCountryStep";
import { useClubCountryGate } from "@/hooks/useClubCountryGate";

function Harness() {
  const gate = useClubCountryGate();
  return (
    <div>
      <ClubCountryStep gate={gate} />
      <button type="button" onClick={() => gate.setCountry("AU")}>pick AU</button>
      <button type="button" onClick={() => gate.setCountry("NZ")}>pick NZ</button>
      <button type="button" disabled={!gate.canRegister}>Create Club</button>
    </div>
  );
}
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><Harness /></MemoryRouter>
  </QueryClientProvider>,
);
const create = () => screen.getByRole("button", { name: "Create Club" });

beforeEach(() => {
  backend.config = BUILT_IN_COUNTRY_AVAILABILITY;
  backend.fails = false;
  backend.decision = "blocked";
  backend.known = "AU";
  backend.interest.mockClear();
});

describe("club registration country step", () => {
  it("lets an Australian club register only after the country is confirmed", async () => {
    show();
    const confirm = await screen.findByRole("checkbox", { name: /I confirm my club operates in Australia/ });
    expect(create()).toBeDisabled();
    fireEvent.click(confirm);
    expect(create()).toBeEnabled();
  });

  it("blocks a country that is coming soon with the agreed message and an interest form", async () => {
    backend.known = "NZ";
    show();
    expect(await screen.findByText("Ignite Club HQ is currently available in Australia. We're working to bring Ignite to more countries soon.")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /I confirm my club operates/ })).toBeNull();
    expect(create()).toBeDisabled();

    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
    const send = screen.getByRole("button", { name: "Keep me posted" });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "coach@example.org" } });
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /I'm 18 or over/ }));
    fireEvent.click(send);
    await waitFor(() => expect(backend.interest).toHaveBeenCalledWith({ email: "coach@example.org", name: "", country: "NZ", accountRef: "aaaaa-aa" }));
    expect(await screen.findByText(/we'll email you when Ignite Club HQ is available in New Zealand/)).toBeInTheDocument();
  });

  it("does not trust the device: an Australian travelling in New Zealand picks Australia and registers", async () => {
    backend.known = "NZ";
    show();
    await screen.findByText(/Ignite isn't in New Zealand yet/);
    fireEvent.click(screen.getByRole("button", { name: "pick AU" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /I confirm my club operates in Australia/ }));
    expect(create()).toBeEnabled();
  });

  it("drops the confirmation when the country changes", async () => {
    show();
    fireEvent.click(await screen.findByRole("checkbox", { name: /operates in Australia/ }));
    expect(create()).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "pick NZ" }));
    await screen.findByText(/Ignite isn't in New Zealand yet/);
    expect(create()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "pick AU" }));
    expect(await screen.findByRole("checkbox", { name: /operates in Australia/ })).not.toBeChecked();
    expect(create()).toBeDisabled();
  });

  it("opens a pilot country only for an account the backend has approved", async () => {
    backend.known = "NZ";
    backend.config = { ...BUILT_IN_COUNTRY_AVAILABILITY, overrides: { NZ: "pilot_only" } };
    backend.decision = "approved";
    show();
    expect(await screen.findByText(/approved to register a club in New Zealand/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /operates in New Zealand/ }));
    expect(create()).toBeEnabled();
  });

  it("shows the pilot notice and the account ID to someone who is not approved", async () => {
    backend.known = "NZ";
    backend.config = { ...BUILT_IN_COUNTRY_AVAILABILITY, overrides: { NZ: "pilot_only" } };
    show();
    expect(await screen.findByText(/invitation-only pilot in New Zealand/)).toBeInTheDocument();
    expect(screen.getByText("aaaaa-aa")).toBeInTheDocument();
    expect(create()).toBeDisabled();
  });

  it("keeps unavailable countries closed but still accepts interest", async () => {
    backend.known = "NZ";
    backend.config = { ...BUILT_IN_COUNTRY_AVAILABILITY, overrides: { NZ: "unavailable" } };
    show();
    expect(await screen.findByText("Ignite isn't available in New Zealand")).toBeInTheDocument();
    expect(create()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Keep me posted" })).toBeInTheDocument();
  });

  it("follows an admin change without new code", async () => {
    backend.known = "NZ";
    backend.config = { ...BUILT_IN_COUNTRY_AVAILABILITY, overrides: { NZ: "available" } };
    show();
    fireEvent.click(await screen.findByRole("checkbox", { name: /operates in New Zealand/ }));
    expect(create()).toBeEnabled();
  });

  it("stays closed when availability cannot be checked", async () => {
    backend.fails = true;
    show();
    expect(await screen.findByText(/couldn't check whether Ignite is available in Australia/)).toBeInTheDocument();
    expect(create()).toBeDisabled();
  });

  it("asks for a country when the device suggests none", async () => {
    backend.known = null;
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "Europe/London" } as Intl.ResolvedDateTimeFormatOptions);
    const languages = vi.spyOn(navigator, "languages", "get").mockReturnValue(["en"]);
    show();
    expect(await screen.findByText("Choose a country")).toBeInTheDocument();
    expect(create()).toBeDisabled();
    zone.mockRestore(); languages.mockRestore();
  });
});
