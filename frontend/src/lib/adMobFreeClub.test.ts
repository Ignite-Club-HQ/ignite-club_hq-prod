import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmOneTeamFreeClub } from "./adMobFreeClub";

const mocks = vi.hoisted(() => ({
  getClub: vi.fn(), getTeam: vi.fn(), listTeams: vi.fn(), getRoles: vi.fn(), getIap: vi.fn(),
  identity: vi.fn(),
}));

vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_area: string, providers: { icp: (ctx: unknown) => unknown }) =>
    providers.icp({ identity: { getPrincipal: () => ({ toText: mocks.identity }) } }),
}));
vi.mock("@/live/features/club", () => ({
  getLiveClubSubscription: mocks.getClub,
  getLiveTeamSubscription: mocks.getTeam,
  listLiveTeams: mocks.listTeams,
}));
vi.mock("@/live/features/membership", () => ({ getLiveMyRoleGrants: mocks.getRoles }));
vi.mock("@/live/features/proAccess", () => ({
  fetchLiveCallerIapPro: mocks.getIap,
  liveHasAnyPro: (subscription?: { is_pro?: boolean }) => subscription?.is_pro === true,
}));

const activeTeam = { id: "team", is_active: true, archived: false, is_shell: false, deleted_at_ms: [] };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.identity.mockReturnValue("account");
  mocks.getClub.mockResolvedValue(null);
  mocks.getTeam.mockResolvedValue(null);
  mocks.listTeams.mockResolvedValue([activeTeam]);
  mocks.getRoles.mockResolvedValue([{ club: ["club"], team: [] }]);
  mocks.getIap.mockResolvedValue(false);
});

describe("AdMob subscription gate", () => {
  it("allows only the selected, confirmed one-team Free membership", async () => {
    await expect(confirmOneTeamFreeClub("account", "club")).resolves.toBe(true);
    await expect(confirmOneTeamFreeClub("other", "club")).resolves.toBe(false);
    await expect(confirmOneTeamFreeClub("account", "other-club")).resolves.toBe(false);
    mocks.listTeams.mockResolvedValue([activeTeam, { ...activeTeam, id: "other" }]);
    await expect(confirmOneTeamFreeClub("account", "club")).resolves.toBe(false);
  });

  it("blocks paid clubs, team trials and account-level purchases", async () => {
    mocks.getClub.mockResolvedValue({ plan: "standard" });
    await expect(confirmOneTeamFreeClub("account", "club")).resolves.toBe(false);
    mocks.getClub.mockResolvedValue({ plan: "free", is_trial: true });
    await expect(confirmOneTeamFreeClub("account", "club")).resolves.toBe(false);
    mocks.getClub.mockResolvedValue(null);
    mocks.getTeam.mockResolvedValue({ is_trial: true });
    await expect(confirmOneTeamFreeClub("account", "club")).resolves.toBe(false);
    mocks.getTeam.mockResolvedValue(null);
    mocks.getIap.mockResolvedValue(true);
    await expect(confirmOneTeamFreeClub("account", "club")).resolves.toBe(false);
  });

  it("propagates an unresolved entitlement so the placement stays closed", async () => {
    mocks.getTeam.mockRejectedValue(new Error("unavailable"));
    await expect(confirmOneTeamFreeClub("account", "club")).rejects.toThrow("unavailable");
  });
});
