import { describe, expect, it, vi } from "vitest";

// Independent unit coverage for the public invite dispatcher; JoinTeamPage's
// component tests mock this module and cannot cover provider selection.
vi.mock("./targetRegistry", () => ({ getActiveIcpTarget: () => ({ canisterIds: { club_domain: "g1" } }) }));
vi.mock("./publicGroupReads", () => ({
  readFreshPublicTargets: async () => [
    { canisterIds: { club_domain: "g1" } },
    { canisterIds: { club_domain: "g2" } },
  ],
}));
vi.mock("@icp-sdk/core/agent", () => ({
  AnonymousIdentity: class {
    getPrincipal() { return { isAnonymous: () => true }; }
  },
}));

import { readInvitePreview } from "./invitePreview";

describe("public invitation preview", () => {
  it("a real 16-character team join token reaches the email-club lookup", async () => {
    const supabase = vi.fn(async () => ({ source: "email", team: "Varsity Boys" }));
    const icp = vi.fn(async () => null);
    expect(await readInvitePreview("fdPnPKUArKAW36Xg", { supabase, icp } as any)).toEqual({ source: "email", team: "Varsity Boys" });
    expect(supabase).toHaveBeenCalledTimes(1);
  });

  it.each(["fdPnPKUArKAW36Xg", "tok-0123456789abcdef0123456789abcdef", "abc", "A_b-C9", "x".repeat(64)])(
    "asks both places for %s, whatever its shape", async token => {
      const supabase = vi.fn(async () => null);
      const icp = vi.fn(async () => null);
      expect(await readInvitePreview(token, { supabase, icp } as any)).toBeNull();
      expect(supabase).toHaveBeenCalledTimes(1);
      expect(icp).toHaveBeenCalledTimes(2);
    });

  it("a secure-sign-in share link is found on its owning group", async () => {
    const supabase = vi.fn(async () => null);
    const icp = vi.fn(async (ctx: any) => ctx.target.canisterIds.club_domain === "g2" ? { source: "icp", role: "parent" } : null);
    expect(await readInvitePreview("tok-0123456789abcdef0123456789abcdef", { supabase, icp } as any)).toEqual({ source: "icp", role: "parent" });
  });

  it("pinv- pending invitations keep their own secure-sign-in path", async () => {
    const supabase = vi.fn();
    const icp = vi.fn(async (ctx: any) => ctx.target.canisterIds.club_domain === "g2" ? { id: "pinv-member", club_id: "club" } : null);
    expect(await readInvitePreview("pinv-member", { supabase, icp } as any)).toEqual({ id: "pinv-member", club_id: "club" });
    expect(supabase).not.toHaveBeenCalled();
  });

  it("an email-club link still opens when secure sign-in cannot be reached", async () => {
    const supabase = vi.fn(async () => ({ source: "email" }));
    const icp = vi.fn(async () => { throw new Error("Connection lost"); });
    expect(await readInvitePreview("fdPnPKUArKAW36Xg", { supabase, icp } as any)).toEqual({ source: "email" });
  });

  it("an unanswered lookup is reported as unverified, never as a missing invite", async () => {
    const supabase = vi.fn(async () => { throw new Error("Invitation lookup failed"); });
    const icp = vi.fn(async () => null);
    await expect(readInvitePreview("fdPnPKUArKAW36Xg", { supabase, icp } as any)).rejects.toThrow("Invitation lookup failed");
  });

  it("fails closed if two owners claim the same invitation", async () => {
    const icp = vi.fn(async () => ({ source: "icp" }));
    await expect(readInvitePreview("tok-0123456789abcdef0123456789abcdef", { supabase: vi.fn(async () => null), icp } as any))
      .rejects.toThrow("Invitation has multiple owners");
    const one = vi.fn(async (ctx: any) => ctx.target.canisterIds.club_domain === "g1" ? { source: "icp" } : null);
    await expect(readInvitePreview("shared", { supabase: vi.fn(async () => ({ source: "email" })), icp: one } as any))
      .rejects.toThrow("Invitation has multiple owners");
  });
});
