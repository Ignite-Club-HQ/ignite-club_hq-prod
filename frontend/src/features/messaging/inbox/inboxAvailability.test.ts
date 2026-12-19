import { describe, expect, it } from "vitest";
import { getInboxAvailability, getNativeInboxPresentation, hasInboxDisplayName } from "./inboxAvailability";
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

describe("complete native inbox", () => {
  it("waits during cold resume when only some categories have loaded", () => {
    expect(getNativeInboxPresentation({ accountReady: true, sourcesComplete: false, hasCompleteSnapshot: false })).toBe("waiting");
  });

  it("uses the complete snapshot while refreshing, then replaces it with the live result", () => {
    expect(getNativeInboxPresentation({ accountReady: true, sourcesComplete: false, hasCompleteSnapshot: true })).toBe("saved");
    expect(getNativeInboxPresentation({ accountReady: true, sourcesComplete: true, hasCompleteSnapshot: true })).toBe("live");
  });

  it("waits for account and scope readiness, even if a snapshot has been read", () => {
    expect(getNativeInboxPresentation({ accountReady: false, sourcesComplete: false, hasCompleteSnapshot: true })).toBe("waiting");
  });
});
