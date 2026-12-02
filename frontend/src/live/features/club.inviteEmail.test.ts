import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ send: vi.fn(), warning: vi.fn() }));
vi.mock("../domains", () => ({ connectLiveClubDomain: async () => ({ actor: { send_invite_email: mocks.send } }) }));
vi.mock("sonner", () => ({ toast: { warning: mocks.warning } }));
import { sendLiveInviteEmail } from "./club";
import type { FeatureBackendContext } from "../featureRouter";
const ctx = { identity: {}, target: {} } as unknown as FeatureBackendContext;
describe("ICP invitation delivery", () => {
  beforeEach(() => vi.clearAllMocks());
  it("uses the club sender once with the normalized invitation address", async () => {
    mocks.send.mockResolvedValue({ Ok: null });
    expect(await sendLiveInviteEmail(ctx, "invite-1", " TEST@example.com ")).toBe("sent");
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith("invite-1", "test@example.com");
    expect(mocks.warning).not.toHaveBeenCalled();
  });
  it("preserves an unconfigured send refusal instead of reporting delivery", async () => {
    mocks.send.mockResolvedValue({ Err: "Email sending is not set up yet; share the link instead" });
    expect(await sendLiveInviteEmail(ctx, "invite-1", "test@example.com")).toEqual({ failed: "Email sending is not set up yet; share the link instead" });
    expect(mocks.warning).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it("does not retry an uncertain email outcome", async () => {
    mocks.send.mockRejectedValue(new Error("Unknown outcome"));
    expect(await sendLiveInviteEmail(ctx, "invite-1", "test@example.com")).toEqual({ failed: "Unknown outcome" });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.warning).toHaveBeenCalledTimes(1);
  });
});