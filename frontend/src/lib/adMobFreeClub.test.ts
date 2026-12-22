import { beforeEach, describe, expect, it, vi } from "vitest";
import { readAdPlacementAccess } from "./adMobFreeClub";

const mocks = vi.hoisted(() => ({
  getClub: vi.fn(), getWebsitePayment: vi.fn(), getTeam: vi.fn(), getTeamSubscription: vi.fn(), listTeams: vi.fn(),
  getRoles: vi.fn(), getIap: vi.fn(), getCountries: vi.fn(), identity: vi.fn(),
  backend: "icp" as "icp" | "supabase",
  legacyRows: {} as Record<string, Record<string, unknown>[]>,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      let rows = mocks.legacyRows[table] ?? [];
      const result = () => ({ data: rows, error: null });
      return {
        select() { return this; },
        eq(field: string, value: unknown) { rows = rows.filter(row => row[field] === value); return this; },
        is(field: string, value: unknown) { return this.eq(field, value); },
        in(field: string, values: unknown[]) { rows = rows.filter(row => values.includes(row[field])); return this; },
        maybeSingle() { return { data: rows[0] ?? null, error: null }; },
        then(resolve: (value: ReturnType<typeof result>) => void) { resolve(result()); },
      };
    },
  },
}));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_area: string, providers: { icp: (ctx: unknown) => unknown; supabase: () => unknown }) =>
    mocks.backend === "icp" ? providers.icp({ identity: { getPrincipal: () => ({ toText: mocks.identity }) } }) : providers.supabase(),
}));
vi.mock("@/live/features/club", () => ({
  getLiveClubHomeCountries: mocks.getCountries,
  getLiveClubSubscription: mocks.getClub,
  getLiveClubWebsitePaymentActive: mocks.getWebsitePayment,
  getLiveTeam: mocks.getTeam,
  getLiveTeamSubscription: mocks.getTeamSubscription,
  listLiveTeams: mocks.listTeams,
}));
vi.mock("@/live/features/membership", () => ({ getLiveMyRoleGrants: mocks.getRoles }));
vi.mock("@/live/features/proAccess", async importOriginal => ({
  ...await importOriginal<typeof import("@/live/features/proAccess")>(),
  fetchLiveCallerIapPro: mocks.getIap,
}));

const activeTeam = { id: "team", club_id: "club", is_active: true, archived: false, is_shell: false, deleted_at_ms: [] };
const siblingTeam = { ...activeTeam, id: "sibling" };
const flags = ["is_pro", "is_pro_football", "admin_pro_override", "admin_pro_football_override", "is_trial"] as const;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.backend = "icp";
  mocks.identity.mockReturnValue("account");
  mocks.getClub.mockResolvedValue(null);
  mocks.getWebsitePayment.mockResolvedValue(false);
  mocks.getTeamSubscription.mockResolvedValue(null);
  mocks.getTeam.mockImplementation(async (_ctx, id) => [id === "sibling" ? siblingTeam : activeTeam]);
  mocks.listTeams.mockResolvedValue([activeTeam, siblingTeam]);
  mocks.getRoles.mockResolvedValue([{ club: ["club"], team: [] }]);
  mocks.getIap.mockResolvedValue(false);
  mocks.getCountries.mockImplementation(async (_ctx, ids: string[]) => Object.fromEntries(ids.map(id => [id, "AU"])));
  mocks.legacyRows = {
    user_roles: [{ user_id: "account", club_id: "club", team_id: null }],
    teams: [activeTeam, siblingTeam].map(({ id, club_id }) => ({ id, club_id, is_pro: false, lifecycle_status: "active", is_archived: false, is_shell: false, deleted_at: null })),
  };
});

describe.each(["icp", "supabase"] as const)("%s ad eligibility", backend => {
  beforeEach(() => { mocks.backend = backend; });

  it.each(flags)("handles the %s club entitlement in both club and team placements", async flag => {
    mocks.getClub.mockResolvedValue({ plan: "free", [flag]: true });
    mocks.legacyRows.club_subscriptions = [{ club_id: "club", [flag]: true }];
    await expect(readAdPlacementAccess("account", "club")).resolves.toBe("pro");
    await expect(readAdPlacementAccess("account", "club", "team")).resolves.toBe("pro");
  });

  it.each(flags)("handles the %s team entitlement without removing ads from a different Free team", async flag => {
    mocks.getTeamSubscription.mockImplementation(async (_ctx, id) => id === "team" ? { [flag]: true } : null);
    mocks.legacyRows.team_subscriptions = [{ team_id: "team", [flag]: true }];
    await expect(readAdPlacementAccess("account", "club", "team")).resolves.toBe("pro");
    await expect(readAdPlacementAccess("account", "club", "sibling")).resolves.toBe(backend === "icp" ? "free" : "blocked");
    await expect(readAdPlacementAccess("account", "club")).resolves.toBe("blocked");
    await expect(readAdPlacementAccess("account", null)).resolves.toBe("blocked");
  });

  it("requires membership and a team belonging to the current club", async () => {
    await expect(readAdPlacementAccess("account", "club", "team")).resolves.toBe(backend === "icp" ? "free" : "blocked");
    await expect(readAdPlacementAccess("other", "club")).resolves.toBe("blocked");
    await expect(readAdPlacementAccess("account", "club", "stale-team")).resolves.toBe("blocked");
    await expect(readAdPlacementAccess("account", null, "team")).resolves.toBe("blocked");
  });

  it("protects the combined feed while leaving an explicitly selected Free club eligible", async () => {
    mocks.getRoles.mockResolvedValue([{ club: ["club"], team: [] }, { club: ["another"], team: [] }]);
    mocks.getClub.mockImplementation(async (_ctx, id) => id === "another" ? { plan: "free", is_pro_football: true } : null);
    mocks.legacyRows.user_roles.push({ user_id: "account", club_id: "another", team_id: null });
    mocks.legacyRows.club_subscriptions = [{ club_id: "another", is_pro_football: true }];
    await expect(readAdPlacementAccess("account", "club")).resolves.toBe(backend === "icp" ? "free" : "blocked");
    await expect(readAdPlacementAccess("account", null)).resolves.toBe("pro");
  });
});

it.each(["NZ", "GB", "US", undefined])("blocks combined feeds with a club registered in %s or missing a country", async country => {
  mocks.getRoles.mockResolvedValue([{ club: ["club"], team: [] }, { club: ["other-club"], team: [] }]);
  mocks.getCountries.mockImplementation(async (_ctx, [id]) => id === "club" ? { club: "AU" } : { "other-club": country });
  await expect(readAdPlacementAccess("account", "club")).resolves.toBe("free");
  await expect(readAdPlacementAccess("account", "other-club")).resolves.toBe("blocked");
  await expect(readAdPlacementAccess("account", null)).resolves.toBe("blocked");
});

it("allows a combined feed when every club is verified as Australian and Free", async () => {
  mocks.getRoles.mockResolvedValue([{ club: ["club"], team: [] }, { club: ["second-au-club"], team: [] }]);
  await expect(readAdPlacementAccess("account", null)).resolves.toBe("free");
});

it("cannot classify the placement as Free on a country read failure", async () => {
  mocks.getCountries.mockRejectedValue(new Error("country unavailable"));
  await expect(readAdPlacementAccess("account", "club")).rejects.toThrow("country unavailable");
  await expect(readAdPlacementAccess("account", null)).rejects.toThrow("country unavailable");
});

it("handles the ICP paid plan and account-level purchase and propagates an unresolved lookup", async () => {
  mocks.getClub.mockResolvedValue({ plan: "standard" });
  await expect(readAdPlacementAccess("account", "club")).resolves.toBe("pro");
  mocks.getClub.mockResolvedValue(null);
  mocks.getIap.mockResolvedValue(true);
  await expect(readAdPlacementAccess("account", "club", "team")).resolves.toBe("pro");
  mocks.getTeamSubscription.mockRejectedValue(new Error("unavailable"));
  await expect(readAdPlacementAccess("account", "club")).rejects.toThrow("unavailable");
});

it("protects website-paid clubs and mixed feeds even when the app subscription is missing", async () => {
  mocks.getRoles.mockResolvedValue([{ club: ["club"], team: [] }, { club: ["paid"], team: [] }]);
  mocks.getTeam.mockResolvedValue([{ ...activeTeam, club_id: "paid" }]);
  mocks.getWebsitePayment.mockImplementation(async (_ctx, clubId) => clubId === "paid");
  await expect(readAdPlacementAccess("account", "paid")).resolves.toBe("pro");
  await expect(readAdPlacementAccess("account", "paid", "team")).resolves.toBe("pro");
  await expect(readAdPlacementAccess("account", null)).resolves.toBe("pro");
  await expect(readAdPlacementAccess("account", "club")).resolves.toBe("free");
});

it("blocks unknown website payment status without masking existing Pro benefits", async () => {
  mocks.getWebsitePayment.mockRejectedValue(new Error("unavailable"));
  await expect(readAdPlacementAccess("account", "club")).resolves.toBe("blocked");
  await expect(readAdPlacementAccess("account", "club", "team")).resolves.toBe("blocked");
  await expect(readAdPlacementAccess("account", null)).resolves.toBe("blocked");
  mocks.getIap.mockResolvedValue(true);
  await expect(readAdPlacementAccess("account", "club")).resolves.toBe("pro");
});
