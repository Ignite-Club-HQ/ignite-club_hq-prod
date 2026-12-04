import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  setTarget: vi.fn(),
  supabase: { from: vi.fn(), rpc: vi.fn() },
}));

vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: mocks.dispatch,
  mergeLists: vi.fn(),
  mergeListsById: vi.fn(),
}));
vi.mock("@/live/features/club", () => ({
  deleteLiveNewsPost: mocks.remove,
  getLiveTeam: vi.fn(),
  listLiveNews: vi.fn(),
  listLiveNewsMulti: vi.fn(),
  listLiveTeams: vi.fn(),
  setLiveNewsPostTarget: mocks.setTarget,
  updateLiveNewsPost: mocks.update,
}));
vi.mock("@/live/features/membership", () => ({
  getLiveMyRoleGrants: vi.fn(),
  listLiveMembershipClubs: vi.fn(),
}));
vi.mock("@/live/features/miniLeagues", () => ({ listMyLiveMiniLeagues: vi.fn() }));
vi.mock("@/lab/localRuntimeMode", () => ({ resolveLocalAuthMode: () => false }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "editor" } }) }));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: () => false }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: mocks.supabase }));
vi.mock("@/lib/homeSectionSnapshot", () => ({
  readHomeSectionSnapshot: vi.fn(),
  writeHomeSectionSnapshot: vi.fn(),
}));

import {
  canManageNewsPost,
  deleteClubNewsPost,
  saveClubNewsPostEdit,
  type ClubNewsRow,
} from "./useClubNews";

const savedPost: ClubNewsRow = {
  id: "news-1",
  club_id: "club-1",
  title: "Wicket Keeping 2026–27",
  content: "Sessions start next week.",
  image_url: "https://files.test/old-header.jpg",
  author_id: "editor",
  target_team_ids: null,
  is_important: false,
  published_at: "2026-12-01T09:00:00.000Z",
  revision: 4,
  attachments: [{ kind: "file", url: "https://files.test/plan.pdf", name: "plan.pdf", size: 1200 }],
};

const payload = {
  title: "Wicket Keeping 2026–27 (updated)",
  content: "Sessions start next week. Bring your own gloves.",
  imageUrl: "https://files.test/new-header.jpg",
  targetTeamIds: null,
  targetMiniLeagueId: null,
  targetCompetitionId: null,
  isImportant: true,
  sendPush: false,
  attachments: [{ kind: "file" as const, url: "https://files.test/plan.pdf", name: "plan.pdf", size: 1200 }],
};

function makeChain(result: { data?: unknown; error?: unknown }) {
  const calls: { update?: unknown[]; deleted?: boolean; eq?: unknown[] } = {};
  const chain: Record<string, unknown> = {
    update: vi.fn((value: unknown) => {
      calls.update = [value];
      return chain;
    }),
    delete: vi.fn(() => {
      calls.deleted = true;
      return chain;
    }),
    eq: vi.fn((...args: unknown[]) => {
      calls.eq = args;
      return chain;
    }),
    select: vi.fn(() => chain),
    single: vi.fn(() => Promise.resolve(result)),
    then: (resolve: (value: unknown) => void) => Promise.resolve(result).then(resolve),
  };
  return { chain, calls };
}

describe("Club News edits", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("writes the change back to the saved post instead of publishing a new one", async () => {
    const { chain, calls } = makeChain({ data: { id: "news-1" }, error: null });
    mocks.dispatch.mockImplementation((_feature, providers) => providers.supabase());
    mocks.supabase.from.mockReturnValue(chain);

    await expect(saveClubNewsPostEdit(savedPost, payload)).resolves.toBe("news-1");

    expect(mocks.supabase.from).toHaveBeenCalledWith("club_news");
    expect(calls.update?.[0]).toMatchObject({
      title: "Wicket Keeping 2026–27 (updated)",
      content: "Sessions start next week. Bring your own gloves.",
      image_url: "https://files.test/new-header.jpg",
      is_important: true,
      attachments: [{ kind: "file", url: "https://files.test/plan.pdf", name: "plan.pdf", size: 1200 }],
    });
    expect(calls.eq).toEqual(["id", "news-1"]);
    expect(mocks.supabase.rpc).not.toHaveBeenCalled();
    // The write is scoped to the post's own club and never replayed automatically.
    expect(mocks.dispatch.mock.calls[0][2]).toMatchObject({ clubId: "club-1", attempts: 1 });
  });

  it("only notifies the audience again when the author asks for it", async () => {
    const { chain } = makeChain({ data: { id: "news-1" }, error: null });
    mocks.dispatch.mockImplementation((_feature, providers) => providers.supabase());
    mocks.supabase.from.mockReturnValue(chain);
    mocks.supabase.rpc.mockResolvedValue({ error: null });

    await saveClubNewsPostEdit(savedPost, { ...payload, sendPush: true });

    expect(mocks.supabase.rpc).toHaveBeenCalledWith("notify_club_news", {
      _news_id: "news-1",
      _send_push: true,
    });
  });

  it("sends the canister the post's own revision so a stale editor cannot overwrite it", async () => {
    mocks.dispatch.mockImplementation((_feature, providers) => providers.icp({ clubId: "club-1" }));
    mocks.update.mockResolvedValue({ id: "news-1" });

    await saveClubNewsPostEdit(savedPost, payload);

    expect(mocks.update).toHaveBeenCalledWith(
      { clubId: "club-1" },
      "news-1",
      "Wicket Keeping 2026–27 (updated)",
      "Sessions start next week. Bring your own gloves.",
      "published",
      expect.objectContaining({
        sendPush: false,
        isImportant: true,
        imageUrl: "https://files.test/new-header.jpg",
        attachments: [
          {
            kind: "file",
            url: "https://files.test/plan.pdf",
            name: "plan.pdf",
            size: 1200,
            mimeType: null,
            anchor: null,
          },
        ],
      }),
      4,
    );
    expect(mocks.supabase.from).not.toHaveBeenCalled();
  });

  it("keeps the competition audience registry in step when an edit targets one", async () => {
    mocks.dispatch.mockImplementation((_feature, providers) => providers.icp({ clubId: "club-1" }));
    mocks.update.mockResolvedValue({ id: "news-1" });

    await saveClubNewsPostEdit(savedPost, { ...payload, targetCompetitionId: "comp-1" });

    expect(mocks.setTarget).toHaveBeenCalledWith({ clubId: "club-1" }, "news-1", "competition", "comp-1");
  });

  it("deletes the saved post for everyone through the owning backend", async () => {
    const { chain, calls } = makeChain({ error: null });
    mocks.dispatch.mockImplementation((_feature, providers) => providers.supabase());
    mocks.supabase.from.mockReturnValue(chain);

    await deleteClubNewsPost(savedPost);

    expect(calls.deleted).toBe(true);
    expect(calls.eq).toEqual(["id", "news-1"]);
  });

  it("deletes through the canister when the post lives there", async () => {
    mocks.dispatch.mockImplementation((_feature, providers) => providers.icp({ clubId: "club-1" }));

    await deleteClubNewsPost(savedPost);

    expect(mocks.remove).toHaveBeenCalledWith({ clubId: "club-1" }, "news-1");
    expect(mocks.supabase.from).not.toHaveBeenCalled();
  });
});
