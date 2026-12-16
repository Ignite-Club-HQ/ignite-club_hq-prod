import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { eventKeys } from "@/lab/eventQueryKeys";

const mocks = vi.hoisted(() => ({
  roster: vi.fn(),
  viewer: "viewer",
  listed: vi.fn(),
}));
vi.mock("@/live/features/events", () => ({
  getLiveEventRosterDetailed: mocks.roster,
  getListedLiveEvent: mocks.listed,
  EVENT_ROSTER_READ_DEADLINE_MS: 8000,
}));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_feature: string, providers: any, scope: any) =>
    providers.icp({ identity: { getPrincipal: () => ({ toText: () => mocks.viewer }) }, scope }),
}));

import { readEventAttendance } from "./eventAttendanceRead";

describe("event attendance navigation read", () => {
  beforeEach(() => {
    mocks.viewer = "viewer";
    mocks.listed.mockReset().mockReturnValue({ club_id: "club" });
    mocks.roster.mockReset().mockResolvedValue({
      rsvps: [{ rsvp: { account_id: "viewer", child_id: [], state: "going", notes: "" } }],
      guests: [],
    });
  });

  it("maps the authorized roster to the existing RSVP cache shape", async () => {
    const rows = await readEventAttendance("event", { id: "viewer", profile: { display_name: "Coach" } });
    expect(rows).toEqual([expect.objectContaining({
      id: "event:viewer:self", status: "going", child_id: null, profiles: expect.objectContaining({ display_name: "Coach" }),
    })]);
  });

  it("rejects a delayed navigation read under a different account", async () => {
    mocks.viewer = "other-viewer";
    await expect(readEventAttendance("event", { id: "viewer" })).rejects.toThrow("Attendance viewer changed");
    expect(mocks.roster).not.toHaveBeenCalled();
  });

  it("shares a tapped event query with the opening detail screen", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const options = {
      queryKey: eventKeys.rsvps("event"),
      queryFn: ({ signal }: { signal: AbortSignal }) => readEventAttendance("event", { id: "viewer" }, undefined, signal),
      meta: { persist: false },
    };
    try {
      const prefetch = client.prefetchQuery(options);
      const detail = client.fetchQuery(options);
      await Promise.all([prefetch, detail]);
      expect(mocks.roster).toHaveBeenCalledTimes(1);
      expect(client.getQueryData(options.queryKey)).toEqual(await detail);
    } finally { client.clear(); }
  });

  it("keeps Schedule previews separate by viewer and club", () => {
    expect(eventKeys.cardAttendance("event", "game", "viewer", "club"))
      .not.toEqual(eventKeys.cardAttendance("event", "game", "other", "club"));
    expect(eventKeys.cardAttendance("event", "game", "viewer", "club"))
      .not.toEqual(eventKeys.cardAttendance("event", "game", "viewer", "other-club"));
  });
});
