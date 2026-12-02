import { describe, expect, it } from "vitest";
import { assignedMemberRoles } from "./assignedMemberRoles";

describe("assignedMemberRoles", () => {
  it.each(["parent", "player", "team_admin", "coach", "club_admin"])("preserves the assigned %s role", (role) => {
    const grant = { role, teamId: "team-1" };
    expect(assignedMemberRoles([{ role: "member" }, grant])).toEqual([grant]);
  });

  it("does not invent a role for membership-only accounts", () => {
    expect(assignedMemberRoles([{ role: "member" }, { role: "basic_user" }, { role: "" }])).toEqual([]);
  });

  it("preserves multiple roles and their original scopes without changing the source", () => {
    const grants = [{ role: "member", teamId: null }, { role: "parent", teamId: "u10" }, { role: "team_admin", teamId: "u12" }];
    expect(assignedMemberRoles(grants)).toEqual(grants.slice(1));
    expect(grants).toHaveLength(3);
  });
});