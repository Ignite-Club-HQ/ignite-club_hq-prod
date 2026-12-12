import { describe, expect, it } from "vitest";
import { inviteProblem, isInviteExpired, missingInviteProblem } from "./inviteStatusMessage";

const now = Date.parse("2027-01-10T00:00:00Z");

describe("join link status messages", () => {
  it("an expired link names the date it expired and who to ask", () => {
    const problem = inviteProblem({ expires_at: "2027-01-06T02:00:00Z" }, "Sam Carter", now);
    expect(problem?.description).toBe("This invite expired on 6 January 2027. Ask Sam Carter for a new link.");
  });
  it("falls back to the team admin when the inviter is unknown", () => {
    expect(inviteProblem({ expires_at: "2027-01-06T02:00:00Z" }, null, now)?.description)
      .toBe("This invite expired on 6 January 2027. Ask your team admin for a new link.");
  });
  it("a used-up link says so instead of calling it invalid", () => {
    const problem = inviteProblem({ expires_at: null, uses_count: 5, max_uses: 5 }, null, now);
    expect(problem?.title).toBe("Invite Already Used");
    expect(problem?.description).toContain("Ask your team admin for a new link.");
  });
  it("a link that is still open has no problem", () => {
    expect(inviteProblem({ expires_at: "2027-02-01T00:00:00Z", uses_count: 3, max_uses: null }, null, now)).toBeNull();
    expect(isInviteExpired({ expires_at: null }, now)).toBe(false);
  });
  it("a revoked or unknown link never reads as just 'invalid'", () => {
    const problem = missingInviteProblem();
    expect(problem.title).not.toMatch(/invalid/i);
    expect(problem.description).toContain("Ask your team admin for a new link.");
  });
});
