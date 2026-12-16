import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ result: vi.fn(), route: vi.fn(), legacy: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: m.legacy } }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: async (feature: string, providers: any, scope: any) => {
    m.route(feature, scope);
    return providers.icp({});
  },
}));
vi.mock("@/live/features/events", () => ({ getLiveGameResult: m.result }));

import { playerOfMatchAssignmentKey, readPlayerOfMatchAssignment } from "./playerOfMatchAssignment";

describe("shared Player of the Match assignment", () => {
  let client: QueryClient;
  beforeEach(() => {
    vi.clearAllMocks();
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  });
  afterEach(() => client.clear());

  it("shares one in-flight and fresh read for attendance and the card", async () => {
    let resolveResult!: (rows: unknown[]) => void;
    m.result.mockImplementation(() => new Promise(resolve => { resolveResult = resolve; }));
    const options = {
      queryKey: playerOfMatchAssignmentKey("event", "club", "viewer", true),
      queryFn: ({ signal }: { signal: AbortSignal }) => readPlayerOfMatchAssignment("event", "club", true, signal),
      staleTime: 60_000,
    };
    const marker = client.fetchQuery(options);
    const card = client.fetchQuery(options);
    await vi.waitFor(() => expect(m.result).toHaveBeenCalledTimes(1));
    resolveResult([{ mvp_player_id: ["child:player"], mvp_player_name: ["Player"] }]);
    const [first, second] = await Promise.all([marker, card]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ child_id: "player", user_id: null, children: { name: "Player" } });
    expect(await client.fetchQuery(options)).toEqual(first);
    expect(m.result).toHaveBeenCalledTimes(1);
    expect(m.route).toHaveBeenCalledWith("events", { clubId: "club" });
    expect(m.legacy).not.toHaveBeenCalled();
  });

  it("keeps viewers, clubs, events and backends isolated", () => {
    const key = playerOfMatchAssignmentKey("event", "club", "viewer", true);
    for (const other of [
      playerOfMatchAssignmentKey("another-event", "club", "viewer", true),
      playerOfMatchAssignmentKey("event", "other-club", "viewer", true),
      playerOfMatchAssignmentKey("event", "club", "other-viewer", true),
      playerOfMatchAssignmentKey("event", "club", "viewer", false),
    ]) expect(other).not.toEqual(key);
  });

  it("only returns no assignment after a successful read, not a refusal", async () => {
    m.result.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("access refused"));
    await expect(readPlayerOfMatchAssignment("event", "club", true)).resolves.toBeNull();
    await expect(readPlayerOfMatchAssignment("event", "club", true)).rejects.toThrow("access refused");
    expect(m.legacy).not.toHaveBeenCalled();
  });

  it("keeps an adult marker distinct from a child marker", async () => {
    m.result.mockResolvedValue([{ mvp_player_id: ["user:adult"], mvp_player_name: [] }]);
    await expect(readPlayerOfMatchAssignment("event", "club", true)).resolves.toMatchObject({
      user_id: "adult", child_id: null, profiles: { display_name: null },
    });
  });
});
