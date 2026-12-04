import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureBackendContext } from "./featureRouter";
import { readIcpScheduleMemberships } from "./scheduleMemberships";

const mocks = vi.hoisted(() => ({ grants: vi.fn(), teams: vi.fn(), children: vi.fn() }));
vi.mock("./features/membership", () => ({ getLiveMyRoleGrants: mocks.grants }));
vi.mock("./features/club", () => ({ getLiveTeam: mocks.teams, listMyLiveOwnChildren: mocks.children }));
vi.mock("./contentRouting", () => ({
  readContentInScope: (ctx: unknown, _area: string, _scope: unknown, read: (ctx: unknown) => unknown) => read(ctx),
}));
vi.mock("./membershipRouting", () => ({
  readMembershipInScope: (ctx: unknown, _scope: unknown, read: (ctx: unknown) => unknown) => read(ctx),
}));

const ctx = {} as FeatureBackendContext;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.grants.mockResolvedValue([]);
  mocks.children.mockResolvedValue([]);
  mocks.teams.mockImplementation(async (_ctx, id) => [
    { id, club_id: "club", deleted_at_ms: id === "deleted-team" ? [1n] : [] },
  ]);
});

describe("secure Schedule memberships", () => {
  it("keeps a club administrator's club without treating every team as a personal membership", async () => {
    mocks.grants.mockResolvedValue([{ role: "club_admin", club: ["club"], team: [] }]);
    expect(await readIcpScheduleMemberships(ctx)).toMatchObject({ clubIds: ["club"], teamIds: [], clubAdminClubIds: ["club"] });
    expect(mocks.teams).not.toHaveBeenCalled();
  });

  it("uses a verified child's current team even when their guardian has no explicit role", async () => {
    mocks.children.mockResolvedValue([{ teams: ["child-team", "deleted-team", "child-team"] }]);
    expect(await readIcpScheduleMemberships(ctx)).toMatchObject({ clubIds: ["club"], teamIds: ["child-team"], roles: [] });
    expect(mocks.children).toHaveBeenCalledOnce();
    expect(mocks.teams).toHaveBeenCalledTimes(2);
  });

  it("reuses an already scoped team grant and keeps it if the family read fails", async () => {
    mocks.grants.mockResolvedValue([{ role: "coach", club: ["club"], team: ["team"] }]);
    mocks.children.mockRejectedValue(new Error("Family read unavailable"));
    expect(await readIcpScheduleMemberships(ctx)).toMatchObject({ clubIds: ["club"], teamIds: ["team"] });
    expect(mocks.teams).not.toHaveBeenCalled();
  });
});
