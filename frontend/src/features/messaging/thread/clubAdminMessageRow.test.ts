import { describe, expect, it } from "vitest";
import { clubAdminDate, clubAdminLiveRow, clubAdminTimeLabel, isClubAdminDisplayRow } from "./clubAdminMessageRow";

describe("club-admin message display", () => {
  it("maps a confirmed ICP send into the same display row as history", () => {
    const row = clubAdminLiveRow({
      id: "message-12", conversation_id: "admin-thread", sender: { toText: () => "member" },
      body: "Can you help?", created_at_ms: 1_700_000_000_000n, edited_at_ms: [],
      attachment: [{ kind: "image", url: [], ref_id: "photo-ref" }], reply_to_id: ["message-9"],
    }, new Map([["message-9", "Club reply"]]));
    expect(row).toMatchObject({
      id: "message-12", conversation_id: "admin-thread", author_id: "member", text: "Can you help?",
      created_at: "2023-11-14T22:13:20.000Z", reply_to_id: "message-9", reply_to: { text: "Club reply" },
      image_url: "photo-ref",
    });
    expect(clubAdminTimeLabel(clubAdminDate(row.created_at))).toMatch(/^\d{1,2}:\d{2} [AP]M$/);
  });

  it.each([undefined, null, "", "not a timestamp"])("omits the time for an invalid cached timestamp (%s)", value => {
    const date = clubAdminDate(value);
    expect(date).toBeNull();
    expect(clubAdminTimeLabel(date)).toBe("");
  });

  it("discards a cached raw acknowledgement while retaining display rows with a missing timestamp", () => {
    const receipt = { id: "m", body: "Hello", sender: "member", created_at_ms: 1_700_000_000_000n };
    const displayRow = { id: "m", text: "Hello", author_id: "member" };
    expect([receipt, displayRow].filter(isClubAdminDisplayRow)).toEqual([displayRow]);
  });
});
