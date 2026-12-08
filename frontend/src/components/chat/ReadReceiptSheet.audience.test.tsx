import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  from: vi.fn(), profile: vi.fn(), receipts: vi.fn(), group: vi.fn(), strict: false,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: db.from } }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_: unknown, providers: { supabase: () => unknown; icp: (ctx: unknown) => unknown }) =>
    db.strict ? providers.icp({}) : providers.supabase(),
}));
vi.mock("@/live/strictIcpTransport", () => ({ strictIcpActive: () => db.strict }));
vi.mock("@/live/privateClubNameDisplayMode", () => ({ privateClubNameDisplaysEnabled: () => db.strict }));
vi.mock("@/live/privateProfileSearchMode", () => ({ privateProfileSearchRehearsalEnabled: () => false }));
vi.mock("@/hooks/usePrivateChatProfiles", () => ({
  usePrivateChatProfiles: () => (id: string) => ({ display_name: id, avatar_url: null }),
}));
vi.mock("@/live/features/messaging", () => ({ listLiveReadReceipts: db.receipts, getLiveGroupMetadata: db.group, listLiveBroadcastMessageReaders: vi.fn() }));
vi.mock("@/lib/profileCache", () => ({ selectCachedProfilesByIds: db.profile }));

import { ReadReceiptSheet } from "./ReadReceiptSheet";

function serve(tables: Record<string, unknown>) {
  db.from.mockImplementation((table: string) => {
    const queries = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockReturnThis(),
      then: (resolve: (result: unknown) => unknown) => Promise.resolve(tables[table]).then(resolve),
    };
    return queries;
  });
}

const props = {
  open: true, onOpenChange: vi.fn(), readers: [{ user_id: "imprecise-frontier", display_name: "Wrong reader", avatar_url: null }],
  messageId: "selected", contextId: "team", messageType: "team" as const, currentUserId: "viewer",
};

describe("read receipt audience", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.strict = false;
    db.profile.mockImplementation(async (ids: string[]) => ({
      data: ids.map(id => ({ id, display_name: id === "unread-human" || id === "club-bot" ? "Club Name" : id, avatar_url: null })),
    }));
  });

  it("omits the owning club bot by ID and keeps a human with the same name", async () => {
    serve({
      message_reads: { data: [{ user_id: "actual-reader" }] },
      user_roles: { data: ["actual-reader", "club-bot", "unread-human", "viewer", "unread-human"].map(user_id => ({ user_id })) },
      teams: { data: { club_id: "owning-club" } },
      clubs: { data: { bot_user_id: "club-bot" } },
    });
    render(<ReadReceiptSheet {...props} />);

    expect(await screen.findByText("actual-reader")).toBeVisible();
    expect(screen.getByText("Read (1)")).toBeVisible();
    expect(screen.getByText("Not yet read (1)")).toBeVisible();
    expect(screen.getByText("Club Name")).toBeVisible();
    expect(screen.queryByText("Wrong reader")).toBeNull();
    expect(db.profile).toHaveBeenCalledOnce();
    expect(db.profile).toHaveBeenCalledWith(["actual-reader", "unread-human"]);
    const tableCalls = db.from.mock.calls;
    const queries = db.from.mock.results;
    expect(queries[tableCalls.findIndex(([table]) => table === "clubs")].value.eq).toHaveBeenCalledWith("id", "owning-club");
    expect(queries[tableCalls.findIndex(([table]) => table === "message_reads")].value.eq).toHaveBeenCalledWith("team_message_id", "selected");
  });

  it("shows an error and retries the exact message after a receipt read fails", async () => {
    const tables: Record<string, unknown> = {
      message_reads: { error: new Error("Network unavailable") },
      user_roles: { data: [{ user_id: "actual-reader" }] },
      clubs: { data: {} },
    };
    serve(tables);
    render(<ReadReceiptSheet {...props} messageType="club" contextId="club" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load read receipts.");
    expect(screen.queryByText("No one has read this yet")).toBeNull();
    tables.message_reads = { data: [{ user_id: "actual-reader" }] };
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("actual-reader")).toBeVisible();
  });

  it("loads the selected ICP message without reading Supabase or substituting frontier readers", async () => {
    db.strict = true;
    const principal = (id: string) => ({ toText: () => id });
    db.receipts.mockResolvedValue([
      { messageId: "different", read: true, user: principal("different-message-reader") },
      { messageId: "selected", read: true, user: principal("exact reader") },
    ]);
    db.group.mockResolvedValue({ members: [principal("exact reader"), principal("unread reader")] });
    render(<ReadReceiptSheet {...props} messageType="group" contextId="group" />);

    expect(await screen.findByText("exact reader")).toBeVisible();
    expect(screen.getByText("unread reader")).toBeVisible();
    expect(db.receipts).toHaveBeenCalledWith({}, "group");
    expect(db.from).not.toHaveBeenCalled();
    expect(screen.queryByText("Wrong reader")).toBeNull();
    expect(screen.queryByText("different-message-reader")).toBeNull();
  });
});
