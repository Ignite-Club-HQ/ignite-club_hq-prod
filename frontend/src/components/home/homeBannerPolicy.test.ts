import { describe, it, expect } from "vitest";
import { EMPTY_HOME_BANNER, homeBannerImage, canManageHomeBanner } from "./homeBannerPolicy";

describe("optional club Home banner", () => {
  const photo = "https://example.test/club.jpg";
  it("defaults off", () => {
    expect(EMPTY_HOME_BANNER).toEqual({ enabled: false, imageUrl: null });
    expect(homeBannerImage("club-1", EMPTY_HOME_BANNER)).toBeNull();
  });
  it("never displays a club photograph on My Ignite", () => {
    expect(homeBannerImage(null, { enabled: true, imageUrl: photo })).toBeNull();
  });
  it("only displays an enabled selected-club photograph", () => {
    expect(homeBannerImage("club-1", { enabled: true, imageUrl: photo })).toBe(photo);
    expect(homeBannerImage("club-1", { enabled: false, imageUrl: photo })).toBeNull();
    expect(homeBannerImage("club-1", { enabled: true, imageUrl: null })).toBeNull();
  });
  it("rejects unsafe image references", () => {
    expect(homeBannerImage("club-1", { enabled: true, imageUrl: "javascript:alert(1)" })).toBeNull();
  });
  it("limits controls to admins of the selected club", () => {
    expect(canManageHomeBanner(false, "club-1", [{ role: "club_admin", club_id: "club-2" }], true)).toBe(false);
    expect(canManageHomeBanner(false, "club-1", [{ role: "player", club_id: "club-1" }], true)).toBe(false);
    expect(canManageHomeBanner(false, "club-1", [{ role: "club_admin", club_id: "club-1" }], true)).toBe(true);
  });
  it("does not grant cover-photo access through app-admin status alone", () => {
    expect(canManageHomeBanner(true, "club-1", [], true)).toBe(false);
    expect(canManageHomeBanner(true, null, [], true)).toBe(false);
  });
  it("permits an app admin who also holds club-admin access for that club", () => {
    expect(canManageHomeBanner(true, "club-1", [{ role: "club_admin", club_id: "club-1" }], true)).toBe(true);
  });
  it("requires the club-wide grant rather than a team-scoped grant", () => {
    expect(canManageHomeBanner(false, "club-1", [{ role: "club_admin", club_id: "club-1", team_id: "team-1" }], true)).toBe(false);
  });
  it.each(["player", "parent", "coach", "team_admin", "committee_member"])("does not grant cover-photo access to %s", role => {
    expect(canManageHomeBanner(false, "club-1", [{ role, club_id: "club-1" }], true)).toBe(false);
  });
  it("requires the club to have Pro", () => {
    expect(canManageHomeBanner(false, "club-1", [{ role: "club_admin", club_id: "club-1" }], false)).toBe(false);
    expect(homeBannerImage("club-1", { enabled: true, imageUrl: "https://x.test/a.jpg" }, false)).toBeNull();
  });
});
