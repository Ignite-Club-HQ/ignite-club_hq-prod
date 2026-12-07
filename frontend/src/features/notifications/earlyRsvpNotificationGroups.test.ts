import { describe, expect, it } from "vitest";
import { groupEarlyRsvpNotifications } from "./earlyRsvpNotificationGroups";
import { groupNotificationsByRead } from "./notificationOrder";

function award(id: string, secondsBefore: number, read = false) {
  return {
    id,
    type: "early_rsvp_points",
    user_id: "parent",
    club_id: "cricket-club",
    created_at: new Date(Date.UTC(2026, 11, 7) - secondsBefore * 1000).toISOString(),
    message: "🎯 Early bird bonus! Your child earned +5 Reward Points for RSVPing 52 days before the event. Keep it up!",
    read,
  };
}

describe("Early Bird award notifications", () => {
  it("summarizes seven parent and child RSVP awards and retains all their notification IDs", () => {
    const family = Array.from({ length: 7 }, (_, i) => award(`award-${i}`, i));
    family[0].message = "🎯 Early bird bonus! You earned +5 Reward Points for RSVPing 45 days before the event. Keep it up!";
    const rows = groupEarlyRsvpNotifications([...family].reverse());
    expect(rows).toEqual([{
      ...family[0],
      message: "Early bird bonuses for 7 RSVPs. View points history.",
      groupIds: family.map(row => row.id),
    }]);
    expect(family[1].message).toContain("Your child earned");
  });

  it("does not count the same inbox row again after a realtime replay", () => {
    const single = award("award", 0);
    expect(groupEarlyRsvpNotifications([single, { ...single }])).toEqual([single]);
  });

  it("preserves reminders, other clubs and recipients, and awards outside the two-minute window", () => {
    const first = award("first", 0);
    const second = award("second", 120);
    const older = award("older", 121);
    const reminder = { ...award("reminder", 1), message: '🎯 RSVP to "Practice" within the next 2 hours to earn 3 points!' };
    const otherClub = { ...award("other-club", 2), club_id: "other-club" };
    const otherUser = { ...award("other-parent", 3), user_id: "other-parent" };
    expect(groupEarlyRsvpNotifications([older, otherClub, first, second, reminder, otherUser])).toEqual([
      expect.objectContaining({ id: "first", groupIds: ["first", "second"] }),
      reminder, otherClub, otherUser, older,
    ]);
  });

  it("keeps a partially read group unread and preserves its newest date and ID", () => {
    const latest = award("read", 0, true);
    const older = award("unread", 2);
    const grouped = groupNotificationsByRead(groupEarlyRsvpNotifications([latest, older]));
    expect(grouped.read).toEqual([]);
    expect(grouped.unread).toEqual([
      expect.objectContaining({ id: latest.id, created_at: latest.created_at, groupIds: ["read", "unread"] }),
    ]);
  });

  it("groups secure sign-in and legacy rows using their respective club fields", () => {
    const latest = award("first", 0, true);
    const older = award("second", 1);
    const toIcp = ({ club_id, read, ...row }: ReturnType<typeof award>) => ({
      ...row, club: club_id, is_read: read, message: "+5 reward points for responding early!",
    });
    const toLegacy = ({ club_id, ...row }: ReturnType<typeof award>) => ({ ...row, related_id: club_id });
    expect(groupEarlyRsvpNotifications([toIcp(latest), toIcp(older)])).toEqual([
      expect.objectContaining({ is_read: false, groupIds: ["first", "second"] }),
    ]);
    expect(groupEarlyRsvpNotifications([toLegacy(latest), toLegacy(older)])).toEqual([
      expect.objectContaining({ read: false, groupIds: ["first", "second"] }),
    ]);
  });
});
