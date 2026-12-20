import { describe, expect, it } from "vitest";
import { getInboxAvailability, getNativeInboxPresentation, hasInboxDisplayName, selectProgressiveInboxRows } from "./inboxAvailability";
import type { InboxConversation } from "./inboxReadModel";

const row = (type: InboxConversation["type"], name: string): InboxConversation => ({
  type, name, id: type, key: type, link: "/messages", lastActivity: "", unreadCount: 0, isMuted: false,
});
const sources = ["teams", "clubs", "groups", "dms", "admin"].map(id => ({ id, ready: false }));

describe("progressive inbox availability", () => {
  it("counts visible teams and clubs while their sources are still updating", () => {
    expect(getInboxAvailability(sources, sources, [
      row("broadcast", "Announcements"), row("team", "U8 Rockets"),
      row("club", "Ignite Test Demo Club"), row("dm", "Unknown User"),
    ])).toEqual({
      available: 2,
      pending: sources.slice(2),
      updating: sources.slice(0, 2),
    });
  });

  it("counts settled empty categories and visible rows only once per category", () => {
    expect(getInboxAvailability([{ id: "teams", ready: true }, ...sources.slice(1)], sources.slice(1), [
      row("group", "Coaches"), row("league", "League"), row("dm", "Alex Smith"),
    ]).available).toBe(3);
  });

  it.each(["", "  ", "Unknown User", " unknown USER ", "pii-display-name:unresolved"])(
    "holds a DM with unresolved display name %j", name => {
      expect(hasInboxDisplayName(row("dm", name))).toBe(false);
    },
  );

  it("reveals a DM when its name arrives and keeps the support chat", () => {
    const unresolved = row("dm", "Unknown User");
    expect([unresolved].filter(hasInboxDisplayName)).toEqual([]);
    expect([{ ...unresolved, name: "Alex Smith" }, row("dm", "Ignite Support")].filter(hasInboxDisplayName))
      .toHaveLength(2);
  });
});

describe("native inbox presentation", () => {
  it("waits when no live category has loaded and there is no saved inbox", () => {
    expect(getNativeInboxPresentation({ accountReady: true, sourcesComplete: false, hasCompleteSnapshot: false, hasReadySource: false })).toBe("waiting");
  });

  it("shows four successful categories while the direct-message query is pending", () => {
    const ready = new Set(["teams", "clubs", "groups", "admin"]);
    const team = row("team", "U12 Lions");
    const club = row("club", "Ignite Test Demo Club");
    const group = row("group", "Coaches");
    const admin = row("admin_group", "Club admins");
    const dm = row("dm", "Alex Smith");
    const rows = [team, dm, club, group, admin];
    expect(getNativeInboxPresentation({
      accountReady: true, sourcesComplete: false, hasCompleteSnapshot: false, hasReadySource: true,
    })).toBe("partial");
    expect(selectProgressiveInboxRows(rows, ready)).toEqual([team, club, group, admin]);
    ready.add("dms");
    expect(selectProgressiveInboxRows(rows, ready)).toEqual(rows);
  });

  it("keeps rows from unsettled or failed sources out of the partial list", () => {
    const team = row("team", "U12 Lions");
    const staleGroup = row("group", "Old group");
    const staleDm = row("dm", "Old direct message");
    expect(selectProgressiveInboxRows([team, staleGroup, staleDm], new Set(["teams"]))).toEqual([team]);
  });

  it("uses the complete snapshot while refreshing, then replaces it with the live result", () => {
    expect(getNativeInboxPresentation({ accountReady: true, sourcesComplete: false, hasCompleteSnapshot: true, hasReadySource: true })).toBe("saved");
    expect(getNativeInboxPresentation({ accountReady: true, sourcesComplete: true, hasCompleteSnapshot: true })).toBe("live");
  });

  it("waits for account and scope readiness, even if a snapshot has been read", () => {
    expect(getNativeInboxPresentation({ accountReady: false, sourcesComplete: false, hasCompleteSnapshot: true, hasReadySource: true })).toBe("waiting");
  });
});
