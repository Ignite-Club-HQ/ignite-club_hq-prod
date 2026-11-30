import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { FeatureBackendContext } from "./featureRouter";
import { AnonymousIdentity } from "@icp-sdk/core/agent";
const mocks = vi.hoisted(() => ({ grants: vi.fn(), ownGrants: vi.fn(), inScope: vi.fn(), profile: vi.fn(), names: vi.fn() }));
vi.mock('./clubScopedNames', () => ({ unlockClubScopedNames: mocks.names }));
vi.mock("./features/membership", () => ({ listLiveRoleGrants: mocks.grants, getLiveMyRoleGrants: mocks.ownGrants }));
vi.mock("./identityProfileCache", () => ({ getCachedIcpIdentityProfile: mocks.profile }));
vi.mock("./membershipRouting", () => ({
  readMembershipInScope: (ctx: unknown, scope: unknown, read: (context: unknown) => unknown) => {
    mocks.inScope(ctx, scope);
    return read(ctx);
  },
}));
import { normalizeAccountId, fetchLiveMessagingCandidates, fetchLiveNamedMessagingCandidates, fetchLiveMessagingCandidatesForMember, __resetMessagingRosterMemo } from "./messagingCandidates";

const ctx: FeatureBackendContext = {
  identity: new AnonymousIdentity(),
  target: { provider: "icp", alias: "test", host: "https://icp-api.io", networkKind: "public_mainnet",
    deploymentClass: "public_subnet", canisterIds: { club_domain: "original" } },
};
beforeEach(() => {
  __resetMessagingRosterMemo();
  mocks.grants.mockReset().mockResolvedValue([]);
  mocks.ownGrants.mockReset().mockResolvedValue([]);
  mocks.inScope.mockReset();
  mocks.profile.mockReset().mockReturnValue(null);
  mocks.names.mockReset().mockResolvedValue(new Map());
});
afterEach(() => vi.useRealTimers());

describe("shared club roster warm-up", () => {
  it("reuses Home's authorized read when either picker opens", async () => {
    await fetchLiveMessagingCandidates(ctx, ["club-a"]);
    await fetchLiveMessagingCandidates(ctx, ["club-a"]);
    expect(mocks.grants).toHaveBeenCalledTimes(1);
    expect(mocks.grants).toHaveBeenCalledWith(ctx, "club-a");
  });
  it("never shares a roster across clubs, accounts or destinations", async () => {
    await fetchLiveMessagingCandidates(ctx, ["club-a"]);
    await fetchLiveMessagingCandidates(ctx, ["club-b"]);
    await fetchLiveMessagingCandidates({ ...ctx, target: { ...ctx.target, host: "https://other.example" } }, ["club-a"]);
    await fetchLiveMessagingCandidates({ ...ctx, target: { ...ctx.target, canisterIds: { club_domain: "other" } } }, ["club-a"]);
    await fetchLiveMessagingCandidates({ ...ctx, identity: { ...ctx.identity, getPrincipal: () => ({ toText: () => "other-member" }) } as unknown as FeatureBackendContext["identity"] }, ["club-a"]);
    expect(mocks.grants).toHaveBeenCalledTimes(5);
  });
  it("expires the shared copy after three minutes", async () => {
    vi.useFakeTimers();
    await fetchLiveMessagingCandidates(ctx, ["club-a"]);
    vi.advanceTimersByTime(180_000);
    await fetchLiveMessagingCandidates(ctx, ["club-a"]);
    expect(mocks.grants).toHaveBeenCalledTimes(2);
  });
  it("retires a suspended read after 20 seconds so a retry can succeed", async () => {
    vi.useFakeTimers();
    mocks.grants.mockImplementationOnce(() => new Promise(() => {}));
    const pending = fetchLiveMessagingCandidates(ctx, ["club-a"]);
    const rejected = expect(pending).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(20_000);
    await rejected;
    await fetchLiveMessagingCandidates(ctx, ["club-a"]);
    expect(mocks.grants).toHaveBeenCalledTimes(2);
  });
});

describe("global direct-message contacts", () => {
  const other = "tbifj-jslqb-llr2n-54yzx-waeuk-ponhi-lildr-r5kwc-kfd5q-2sqjk-sqe";

  it('returns the real authorized club name to person selectors without changing membership provisioning', async () => {
    mocks.grants.mockResolvedValue([{ account_id: other, role: 'member', club: ['club-a'], team: [] }]);
    mocks.names.mockResolvedValue(new Map([[other, 'Paul Cranwell']]));
    const candidates = await fetchLiveNamedMessagingCandidates(ctx, ['club-a']);
    expect(candidates[0].display_name).toBe('Paul Cranwell');
    expect(mocks.names).toHaveBeenCalledWith(ctx, 'club-a', [other], undefined);
    mocks.names.mockClear();
    await fetchLiveMessagingCandidates(ctx, ['club-a']);
    expect(mocks.names).not.toHaveBeenCalled();
  });

  it('preserves an actual saved name instead of the principal', async () => {
    mocks.grants.mockResolvedValue([{ account_id: other, role: 'member', club: ['club-a'], team: [] }]);
    mocks.profile.mockReturnValue({ displayName: 'Paul Cranwell', avatarRef: null });
    const candidates = await fetchLiveMessagingCandidates(ctx, ['club-a']);
    expect(candidates[0].display_name).toBe('Paul Cranwell');
    expect(candidates[0].id).toBe(other);
  });

  it.each([null, { displayName: 'pii-display-name:opaque-reference' }])('never uses a principal or private reference as a missing name', async profile => {
    mocks.grants.mockResolvedValue([{ account_id: other, role: 'member', club: ['club-a'], team: [] }]);
    mocks.profile.mockReturnValue(profile);
    const candidates = await fetchLiveMessagingCandidates(ctx, ['club-a']);
    expect(candidates[0].display_name).toBe('Name unavailable');
    expect(candidates[0].id).toBe(other);
  });

  it("discovers every member club when no club is selected", async () => {
    mocks.ownGrants.mockResolvedValue([
      { club: ["club-a"], team: [] },
      { club: ["club-b"], team: [] },
      { club: ["club-a"], team: [] },
    ]);
    mocks.grants.mockImplementation(async (_ctx, clubId) => [
      { account_id: `principal:${other}`, role: "parent", club: [clubId], team: [] },
    ]);

    const candidates = await fetchLiveMessagingCandidatesForMember(ctx, null);

    expect(mocks.ownGrants).toHaveBeenCalledWith(ctx);
    expect(mocks.grants).toHaveBeenCalledTimes(2);
    expect(mocks.inScope).toHaveBeenCalledWith(ctx, { clubId: "club-a" });
    expect(mocks.inScope).toHaveBeenCalledWith(ctx, { clubId: "club-b" });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].roles.map(role => role.clubId).sort()).toEqual(["club-a", "club-b"]);
  });

  it("keeps a selected club scoped without a caller-wide roster read", async () => {
    await fetchLiveMessagingCandidatesForMember(ctx, "club-a");
    expect(mocks.ownGrants).not.toHaveBeenCalled();
    expect(mocks.grants).toHaveBeenCalledWith(ctx, "club-a");
    expect(mocks.grants).toHaveBeenCalledTimes(1);
  });
});

describe("normalizeAccountId", () => {
  it("strips the club_domain 'principal:' prefix so grants resolve to real principals", () => {
    expect(normalizeAccountId("principal:tbifj-jslqb-llr2n-54yzx-waeuk-ponhi-lildr-r5kwc-kfd5q-2sqjk-sqe"))
      .toBe("tbifj-jslqb-llr2n-54yzx-waeuk-ponhi-lildr-r5kwc-kfd5q-2sqjk-sqe");
  });

  it("leaves bare principal text unchanged", () => {
    expect(normalizeAccountId("2vxsx-fae")).toBe("2vxsx-fae");
  });
});
