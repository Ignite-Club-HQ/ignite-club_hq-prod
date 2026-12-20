import { describe, expect, it } from "vitest";
import { getNewsAudienceTags } from "./newsAudienceTags";

const teams = new Map([["lions", "U12 Lions"], ["hawks", "U10 Hawks"]]);
const competitions = new Map([["cup", "Summer Cup"]]);

describe("Club News audience tags", () => {
  it("gives each targeted team its own named tag", () => {
    expect(getNewsAudienceTags({ target_team_ids: ["lions", "hawks", "lions"] }, teams, competitions)).toEqual([
      { key: "lions", label: "U12 Lions" }, { key: "hawks", label: "U10 Hawks" },
    ]);
  });

  it("shows the competition's name for a competition post", () => {
    expect(getNewsAudienceTags({ target_team_ids: null, target_competition_id: "cup" }, teams, competitions))
      .toEqual([{ key: "cup", label: "Summer Cup" }]);
  });

  it("preserves the audience type when a name is unavailable", () => {
    expect(getNewsAudienceTags({ target_team_ids: ["unknown", "lions", "unavailable"] }, teams, competitions))
      .toEqual([{ key: "lions", label: "U12 Lions" }, { key: "unnamed-teams", label: "2 teams" }]);
    expect(getNewsAudienceTags({ target_team_ids: null, target_competition_id: "unavailable" }, teams, competitions))
      .toEqual([{ key: "unavailable", label: "Competition" }]);
  });

  it("adds no tag to whole-club posts", () => {
    expect(getNewsAudienceTags({ target_team_ids: null }, teams, competitions)).toEqual([]);
  });
});
