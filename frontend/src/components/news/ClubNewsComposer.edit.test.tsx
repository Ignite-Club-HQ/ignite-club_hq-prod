import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  toast: vi.fn(),
  targets: {
    competitions: [] as Array<{ id: string; name: string }>,
    miniLeagues: [] as Array<{ id: string; name: string }>,
  },
}));

vi.mock("@/features/news/useClubNews", () => ({
  saveClubNewsPostEdit: mocks.save,
  useClubTeamsForNews: () => ({ data: [] }),
  useNewsPublishableClubs: () => ({ data: [{ id: "club-1", name: "Club One" }] }),
}));
vi.mock("@/features/news/useNewsAudienceTargets", () => ({
  useNewsAudienceTargets: () => ({ data: mocks.targets }),
}));
vi.mock("@/live/mediaUpload", () => ({
  tryUploadMediaToBlobStore: vi.fn(),
  isIcpMediaUploadUnavailable: () => false,
}));
vi.mock("@/live/features/club", () => ({ setLiveNewsPostTarget: vi.fn() }));
vi.mock("@/live/authBackendMode", () => ({ resolveAuthBackend: () => "supabase" }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "editor" } }) }));
vi.mock("@/hooks/use-toast", () => ({ toast: mocks.toast }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/components/SecureImage", () => ({
  SecureImage: ({ src }: { src: string }) => <img src={src} alt="" />,
}));

import ClubNewsComposer from "./ClubNewsComposer";
import type { ClubNewsRow } from "@/features/news/useClubNews";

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
  attachments: [
    { kind: "file", url: "https://files.test/plan.pdf", name: "plan.pdf", size: 1200, anchor: null },
  ],
};

function setup(editPost: ClubNewsRow | null = savedPost) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <ClubNewsComposer open defaultClubId="club-1" editPost={editPost} onOpenChange={onOpenChange} />
    </QueryClientProvider>,
  );
  return { onOpenChange };
}

describe("Club News composer editing", () => {
  beforeEach(() => {
    mocks.targets.competitions = [];
    mocks.targets.miniLeagues = [];
  });

  it("loads the saved post into the form instead of an empty one", () => {
    setup();
    expect(screen.getByDisplayValue("Wicket Keeping 2026–27")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Sessions start next week.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    expect(screen.getByText("plan.pdf")).toBeInTheDocument();
  });

  it("does not re-notify people who have already seen the post", () => {
    setup();
    expect(screen.getByRole("switch", { name: /send push notification/i })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("saves the edit against the same post, keeping its photos and files", async () => {
    mocks.save.mockResolvedValue("news-1");
    setup();
    fireEvent.change(screen.getByDisplayValue("Wicket Keeping 2026–27"), {
      target: { value: "Wicket Keeping moved to Fridays" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    const [post, payload] = mocks.save.mock.calls[0];
    expect(post.id).toBe("news-1");
    expect(payload).toMatchObject({
      title: "Wicket Keeping moved to Fridays",
      content: "Sessions start next week.",
      imageUrl: "https://files.test/old-header.jpg",
      sendPush: false,
      attachments: [
        { kind: "file", url: "https://files.test/plan.pdf", name: "plan.pdf", size: 1200 },
      ],
    });
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "News updated" })),
    );
  });

  it("still publishes a brand new post when nothing is being edited", async () => {
    setup(null);
    expect(screen.getByRole("button", { name: "Publish" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("Wicket Keeping 2026–27")).not.toBeInTheDocument();
  });

  it("never offers a mini league audience, even where old ones still exist", () => {
    mocks.targets.miniLeagues = [{ id: "ml-1", name: "Summer Sixes" }];
    mocks.targets.competitions = [{ id: "comp-1", name: "Friday League" }];
    setup(null);
    expect(screen.queryByRole("button", { name: "Mini league" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Entire club" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Selected teams" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Competition" })).toBeInTheDocument();
  });
});
