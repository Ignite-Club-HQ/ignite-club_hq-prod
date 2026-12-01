import { describe, expect, it } from "vitest";
import { inviteEmailOutcome } from "./inviteEmailOutcome";

describe("invitation email acknowledgement", () => {
  it("marks only an accepted email as sent", () => {
    expect(inviteEmailOutcome("sent").sent).toBe(true);
    expect(inviteEmailOutcome("not_requested").sent).toBe(false);
    expect(inviteEmailOutcome(undefined).sent).toBe(false);
  });
  it("keeps an invitation with unconfigured email unsent", () => {
    expect(inviteEmailOutcome({ failed: "Email sending is not set up yet; share the link instead" }).sent).toBe(false);
  });
  it("does not treat refusal or uncertain delivery as success", () => {
    expect(inviteEmailOutcome({ failed: "Email service refused the invite (403)" }).sent).toBe(false);
    expect(inviteEmailOutcome({ failed: "Email delivery outcome unknown" }).sent).toBe(false);
  });
});