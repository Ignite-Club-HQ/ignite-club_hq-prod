import { beforeEach, describe, expect, it, vi } from "vitest";
import { claimClubReward, redeemClubReward } from "./rewardMutations";

const mocked = vi.hoisted(() => ({
  mode: "icp",
  redeem: vi.fn(),
  claim: vi.fn(),
}));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_feature: string, providers: Record<string, (ctx: unknown) => unknown>) =>
    providers[mocked.mode]({ identity: { getPrincipal: () => ({ toText: () => "caller-principal" }) } }),
}));
vi.mock("@/live/features/points", () => ({
  redeemLiveReward: mocked.redeem,
  fulfillLiveRedemption: mocked.claim,
  subjectForChild: (id: string) => ({ Child: id }),
  subjectForUser: (id: string) => ({ User: id }),
}));

const redemption = { clubId: "club", rewardId: "reward", childId: null, requestId: "one-attempt" };
beforeEach(() => {
  vi.resetAllMocks();
  mocked.mode = "icp";
});

describe("Home and Profile reward write routing", () => {
  it("uses the signed principal and preserves the retry key without calling Supabase", async () => {
    const email = vi.fn();
    mocked.redeem.mockRejectedValueOnce(new Error("ICP unavailable")).mockResolvedValue({ id: "redemption" });
    await expect(redeemClubReward(redemption, email)).rejects.toThrow("ICP unavailable");
    await expect(redeemClubReward(redemption, email)).resolves.toEqual({ id: "redemption" });
    expect(mocked.redeem.mock.calls.map(args => args.slice(1))).toEqual([
      ["club", { User: "caller-principal" }, "reward", "one-attempt"],
      ["club", { User: "caller-principal" }, "reward", "one-attempt"],
    ]);
    expect(email).not.toHaveBeenCalled();
  });

  it("propagates an ICP claim failure and never runs the email mutation", async () => {
    const email = vi.fn();
    mocked.claim.mockRejectedValue(new Error("Not authorized"));
    await expect(claimClubReward("club", "redemption", email)).rejects.toThrow("Not authorized");
    expect(email).not.toHaveBeenCalled();
  });

  it("keeps email-mode redemption and claim on the existing callbacks", async () => {
    mocked.mode = "supabase";
    const email = vi.fn().mockResolvedValue({ id: "email-redemption" });
    await expect(redeemClubReward(redemption, email)).resolves.toEqual({ id: "email-redemption" });
    await claimClubReward("club", "redemption", email);
    expect(email).toHaveBeenCalledTimes(2);
    expect(mocked.redeem).not.toHaveBeenCalled();
    expect(mocked.claim).not.toHaveBeenCalled();
  });
});
