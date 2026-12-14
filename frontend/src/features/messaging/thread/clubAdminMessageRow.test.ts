import { describe, expect, it, vi } from "vitest";
import { clubAdminDate, clubAdminLiveRow, clubAdminTimeLabel, isClubAdminDisplayRow, mapLiveClubAdminPage } from "./clubAdminMessageRow";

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

  it("publishes the complete page and reply text before reactions finish", async () => {
    const base = {
      conversation_id: "thread", sender: { toText: () => "member" },
      created_at_ms: 1_700_000_000_000n, edited_at_ms: [], attachment: [],
    } as const;
    const rows: Parameters<typeof mapLiveClubAdminPage>[0] = [
      { ...base, edited_at_ms: [], attachment: [], id: "m1", body: "First", reply_to_id: [] },
      { ...base, edited_at_ms: [], attachment: [], id: "m2", body: "Second", reply_to_id: ["m1"] },
    ];
    type Reactions = Awaited<ReturnType<Parameters<typeof mapLiveClubAdminPage>[1]>>;
    let finish: (reactions: Reactions) => void = () => {};
    const reactions = new Promise<Reactions>(resolve => { finish = resolve; });
    const ready = vi.fn();
    const opening = mapLiveClubAdminPage(rows, () => reactions, ready);
    expect(ready).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ id: "m1", text: "First", reactions: [] }),
      expect.objectContaining({ id: "m2", text: "Second", reply_to: { text: "First" }, reactions: [] }),
    ]);
    finish([{ message_id: "m2", user: { toText: () => "admin" }, emoji: "👍" }]);
    expect(await opening).toMatchObject([{ id: "m1", reactions: [] }, {
      id: "m2", reactions: [{ user_id: "admin", reaction_type: "👍" }],
    }]);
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
