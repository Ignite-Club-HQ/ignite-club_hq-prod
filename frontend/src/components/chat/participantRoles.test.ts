import { expect, it } from "vitest";
import { primaryRolesByAccount } from "./participantRoles";

it("a club admin who also holds team and app admin roles shows as Club Admin in the club chat", () => {
  const roles = primaryRolesByAccount([
    { account_id: "a", role: "app_admin" },
    { account_id: "a", role: "club_admin" },
    { account_id: "a", role: "team_admin", team: "t1" },
  ]);
  expect(roles.get("a")).toBe("club_admin");
});

it("team chats prefer the role held for that team", () => {
  const roles = primaryRolesByAccount([
    { account_id: "a", role: "coach", team: "t1" },
    { account_id: "a", role: "team_admin", team: "t2" },
  ], "t1");
  expect(roles.get("a")).toBe("coach");
});
