import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MarketplaceSponsors } from "./MarketplaceSponsors";
import {
  active,
  canDisplay,
  market,
  type Placement,
} from "@/live/features/marketplace";
const m = vi.hoisted(() => ({
  placements: vi.fn(),
  status: vi.fn(async () => ({ production: true, open: true })),
  grants: vi.fn(),
  eligible: vi.fn(),
  save: vi.fn(),
  actor: vi.fn(),
}));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "adult" } }),
}));
vi.mock("@/live/authBackendMode", () => ({ resolveAuthBackend: () => "icp" }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_area: any, backend: any) => backend.icp({}),
}));
vi.mock("@/live/features/club", () => ({
  myLiveRoleGrants: m.grants,
  isLiveClubPro: m.eligible,
}));
vi.mock("@/live/icpAgent", () => ({ createLiveActor: m.actor }));
vi.mock("@/live/features/marketplace", async (original) => ({
  ...(await original<typeof import("@/live/features/marketplace")>()),
  businessId: "cqb7g-hyaaa-aaac5-aaera-cai",
  market: async () => ({
    sponsorship_fees:async()=>({bps:1000n,minimum:0n,maximum:[],payments:true,version:0n}),
    marketplace_status: m.status,
    can_enter: async () => true,
    active_placements: m.placements,
    package_catalog: async () => [],
    club_package_net: m.save,
  }),
}));
const ad: Placement = {
  id: 1n,
  revision: 2n,
  club: "a",
  tier: "gold",
  name: "Verified Co",
  ends: BigInt(Date.now() + 600000) * 1000000n,
};
function mount(manage = false) {
  m.grants.mockResolvedValue([{ role: "parent", club: ["a"] }]);
  m.eligible.mockResolvedValue(true);
  m.placements.mockResolvedValue([
    ad,
    ad,
    { ...ad, club: "b", name: "Other club" },
  ]);
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <MarketplaceSponsors club="a" manage={manage} />
    </QueryClientProvider>,
  );
  return client;
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("renders the paid business in the correct club and drops it on reconciliation", async () => {
  const client = mount();
  expect(await screen.findByText("Verified Co")).toBeTruthy();
  expect(screen.getByText("Gold sponsor")).toBeTruthy();
  expect(screen.queryByText("Other club")).toBeNull();
  m.placements.mockResolvedValue([]);
  await client.invalidateQueries();
  await vi.waitFor(() => expect(screen.queryByText("Verified Co")).toBeNull());
});
it("excludes inactive, duplicate and wrong-club rows, and player-only viewers", () => {
  expect(
    active(
      [ad, ad, { ...ad, id: 2n, ends: 1n }, { ...ad, id: 3n, club: "b" }],
      "a",
    ),
  ).toEqual([ad]);
  expect(
    canDisplay(
      [
        { role: "player", club: ["a"] },
        { role: "parent", club: ["b"] },
      ],
      "a",
    ),
  ).toBe(false);
});
it("submits a tier and integer cents from the app manager", async () => {
  mount(true);
  await screen.findByText(/Verified Co/);
  fireEvent.change(screen.getByLabelText("Club amount (AUD)"), {
    target: { value: "125.05" },
  });
  expect(screen.getByText(/Sponsor pays .*137.56.*125.05.*12.51/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("sport"), {
    target: { value: "Netball" },
  });
  fireEvent.change(screen.getByLabelText("region"), {
    target: { value: "WA" },
  });
  fireEvent.change(screen.getByLabelText("benefits"), {
    target: { value: "Signage" },
  });
  fireEvent.submit(screen.getByText("Submit for review").closest("form")!);
  await vi.waitFor(() =>
    expect(m.save).toHaveBeenCalledWith("a", 0n, 0n, {
      create: {
        title: "Platinum",
        gross: 12505n,
        region: "WA",
        sport: "Netball",
        benefits: "Signage",
        days: 365n,
      },
    }, [0n]),
  );
});

it("shows the Dev Gold placement only during paid, undisputed periods", async () => {
  // Replay the observed Dev feed with a relative expiry for repeatable tests.
  const club = "c843a3de-4f72-49b6-9b15-8c7f43e1d902";
  const paid = [{ ...ad, club, name: "Ignite Dev Test Sponsor", ends: BigInt(Date.now() + 30 * 86400000) * 1000000n }];
  m.grants.mockResolvedValue([{ role: "parent", club: [club] }]);
  m.eligible.mockResolvedValue(true);
  m.placements.mockResolvedValue([]);
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <MarketplaceSponsors club={club} />
    </QueryClientProvider>,
  );
  await vi.waitFor(() => expect(m.placements).toHaveBeenCalledWith(club));
  await vi.waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.queryByLabelText("Club sponsor")).toBeNull();
  for (const rows of [paid, [], paid, []]) {
    m.placements.mockResolvedValue(rows);
    await client.invalidateQueries();
    await vi.waitFor(() => {
      expect(!!screen.queryByText(paid[0].name)).toBe(!!rows.length);
      expect(!!screen.queryByText("Gold sponsor")).toBe(!!rows.length);
    });
  }
});
it("hides paid tools and skips placement reads in production registration mode", async () => {
  m.status.mockResolvedValueOnce({production:true, open:false});
  const client = mount(true);
  await vi.waitFor(() => expect(m.status).toHaveBeenCalled());
  await vi.waitFor(() => expect(client.isFetching()).toBe(0));
  expect(m.placements).not.toHaveBeenCalled();
  expect(screen.queryByText("Marketplace sponsorships")).toBeNull();
});
