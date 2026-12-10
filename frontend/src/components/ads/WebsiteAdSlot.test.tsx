import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebsiteAdSlot } from "./WebsiteAdSlot";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  confirm: vi.fn(),
  privacy: vi.fn(),
}));

vi.mock("@/live/domains", () => ({
  connectLiveInsightsDomain: async () => ({ actor: { get_website_ad_inventory: mocks.list } }),
}));
vi.mock("@/live/targetRegistry", () => ({
  getActiveIcpTarget: () => ({ host: "https://dev.test", canisterIds: { insights_domain: "dev-ads" } }),
}));
vi.mock("@/lib/adMobFreeClub", () => ({ confirmAdMobFreeScope: mocks.confirm }));
vi.mock("@/hooks/useAdAnalytics", () => ({
  useAdAnalytics: () => ({ trackView: vi.fn(), trackClick: vi.fn() }),
}));
vi.mock("@/live/loadBackendRouting", () => ({ isSignedInWithEmail: () => false }));
vi.mock("@/components/ads/AdMobPlacement", () => ({
  AdMobPlacement: () => <div>AdMob fallback</div>,
}));
vi.mock("@/components/ads/AdMobPrivacy", () => ({ useAdMobPrivacy: mocks.privacy }));

function creative(placements: string[], end = Date.now() + 60_000) {
  return {
    id: "website-ad-1",
    creative: {
      name: "Sports Store",
      headline: [],
      artwork_url: "https://artwork.test/banner.png",
      link_url: "https://shop.test/",
      paid_from_ms: BigInt(Date.now() - 5_000),
      paid_until_ms: BigInt(end),
      placements,
    },
  };
}

function renderSlot(placement: "home" | "schedule" | "messages", seed?: ReturnType<typeof creative>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (seed) {
    client.setQueryData(["website-ad-bookings", "https://dev.test", "dev-ads"], { enabled: true, ads: [seed] });
    client.setQueryData(["admob-access", "member", "club"], Date.now() + 60_000);
  }
  render(
    <QueryClientProvider client={client}>
      <WebsiteAdSlot placement={placement} account="member" clubId="club" previousSlot={<div>House advert</div>} />
    </QueryClientProvider>,
  );
  return client;
}

describe("website ad slots", () => {
  beforeEach(() => {
    mocks.list.mockReset();
    mocks.confirm.mockResolvedValue(true);
    mocks.privacy.mockReturnValue({ config: { mode: "test" } });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("resolves the booking before mounting any competing ad", async () => {
    let reply: (inventory: { enabled: boolean; ads: ReturnType<typeof creative>[] }) => void = () => undefined;
    mocks.list.mockReturnValue(new Promise(resolve => { reply = resolve; }));
    renderSlot("schedule");
    expect(screen.queryByText("AdMob fallback")).not.toBeInTheDocument();
    expect(screen.queryByText("House advert")).not.toBeInTheDocument();
    reply({ enabled: true, ads: [creative(["schedule"])] });
    expect(await screen.findByRole("link", { name: /Sports Store/ })).toBeInTheDocument();
    expect(screen.queryByText("AdMob fallback")).not.toBeInTheDocument();
  });

  it("uses AdMob for unbooked slots even while an Ignite house ad exists", async () => {
    mocks.list.mockResolvedValue({ enabled: true, ads: [creative(["home"])] });
    renderSlot("messages");
    expect(await screen.findByText("AdMob fallback")).toBeInTheDocument();
    expect(screen.queryByText("Sports Store")).not.toBeInTheDocument();
    expect(screen.queryByText("House advert")).not.toBeInTheDocument();
  });

  it("withholds the paid banner when Free membership is unconfirmed", async () => {
    mocks.confirm.mockResolvedValue(false);
    mocks.list.mockResolvedValue({ enabled: true, ads: [creative(["home"])] });
    renderSlot("home");
    // AdMob rechecks Free membership and consent in its own component.
    expect(await screen.findByText("AdMob fallback")).toBeInTheDocument();
    expect(screen.queryByText("Sports Store")).not.toBeInTheDocument();
  });

  it("removes an open paid banner at its paid-through boundary", async () => {
    vi.useFakeTimers();
    renderSlot("home", creative(["home"], Date.now() + 1_000));
    expect(screen.getByText("Sports Store")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.queryByText("Sports Store")).not.toBeInTheDocument();
    expect(screen.getByText("AdMob fallback")).toBeInTheDocument();
  });

  it("keeps the existing ad rotation while website delivery is disabled", async () => {
    mocks.list.mockResolvedValue({ enabled: false, ads: [] });
    renderSlot("home");
    expect(await screen.findByText("House advert")).toBeInTheDocument();
    expect(screen.queryByText("AdMob fallback")).not.toBeInTheDocument();
  });
});
