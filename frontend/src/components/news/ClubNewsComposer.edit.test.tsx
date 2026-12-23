import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, useNavigate, useSearchParams } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  create: vi.fn(),
  notify: vi.fn(),
  share: vi.fn(),
  upload: vi.fn(),
  compress: vi.fn(),
  toast: vi.fn(),
  targets: {
    competitions: [] as Array<{ id: string; name: string }>,
    miniLeagues: [] as Array<{ id: string; name: string }>,
  },
}));

vi.mock("@/features/news/useClubNews", () => ({
  saveClubNewsPostEdit: mocks.save,
  useClubTeamsForNews: () => ({ data: [{ id: "lions", name: "U12 Lions" }] }),
  useNewsPublishableClubs: () => ({ data: [{ id: "club-1", name: "Club One" }] }),
}));
vi.mock("@/features/news/useNewsAudienceTargets", () => ({
  useNewsAudienceTargets: () => ({ data: mocks.targets }),
}));
vi.mock("@/live/mediaUpload", () => ({
  tryUploadMediaToBlobStore: mocks.upload,
  isIcpMediaUploadUnavailable: () => false,
}));
vi.mock("@/live/features/club", () => ({ setLiveNewsPostTarget: vi.fn() }));
vi.mock("@/live/authBackendMode", () => ({ resolveAuthBackend: () => "supabase" }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "editor" } }) }));
vi.mock("@/hooks/use-toast", () => ({ toast: mocks.toast }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_feature: string, providers: { supabase: () => unknown }) => providers.supabase(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ insert: mocks.create }),
    rpc: mocks.notify,
    functions: { invoke: mocks.share },
  },
}));
vi.mock("@/components/SecureImage", () => ({
  SecureImage: ({ src, alt }: { src: string; alt?: string }) => <img src={src} alt={alt ?? ""} />,
}));

vi.mock("@/lib/imageCompression", () => ({ compressImage: mocks.compress }));
vi.mock("@/lib/pickedFiles", () => ({
  materializePickedFiles: async (files: File[]) => files,
}));

import ClubNewsComposer from "./ClubNewsComposer";
import PendingClubNewsArticle from "./PendingClubNewsArticle";
import { usePendingClubNews, type PendingClubNews } from "@/features/news/pendingClubNews";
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
  function PublishingFlow() {
    const [open, setOpen] = useState(true);
    const [recovery, setRecovery] = useState<PendingClubNews>();
    const [params] = useSearchParams();
    const navigate = useNavigate();
    const pending = usePendingClubNews("editor").find(post => post.id === params.get("publishing"));
    if (pending) return <PendingClubNewsArticle
      post={pending}
      onBack={() => navigate("/news")}
      onEdit={() => {
        setRecovery(pending);
        setOpen(true);
        navigate("/news");
      }}
      onViewPublished={() => {}}
    />;
    return <ClubNewsComposer open={open} defaultClubId="club-1" editPost={editPost} recovery={recovery} onOpenChange={next => {
      onOpenChange(next);
      setOpen(next);
    }} />;
  }
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter><PublishingFlow /></MemoryRouter>
    </QueryClientProvider>,
  );
  return { onOpenChange };
}

describe("Club News composer editing", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.create.mockReturnValue({ select: () => ({ single: async () => ({ data: { id: "new-post" }, error: null }) }) });
    mocks.save.mockImplementation(async (post, _payload, completion) => {
      completion?.checkSession();
      return post.id;
    });
    mocks.notify.mockResolvedValue({ error: null });
    mocks.share.mockResolvedValue({ error: null });
    mocks.upload.mockResolvedValue({ url: "https://files.test/cover.jpg" });
    mocks.compress.mockImplementation(async (file: File) => ({ file }));
    mocks.targets.competitions = [];
    mocks.targets.miniLeagues = [];
  });

  it("loads the saved post into the form instead of an empty one", () => {
    setup();
    expect(screen.getByDisplayValue("Wicket Keeping 2026–27")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Sessions start next week.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(screen.getByRole("button", { name: "Save changes" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    expect(screen.getByText("plan.pdf")).toBeInTheDocument();
  });

  it.each([
    ["Replace cover photo", savedPost],
    ["Add cover photo", { ...savedPost, image_url: null }],
  ] as const)("opens the matching pickers with cover action %s", (coverAction, post) => {
    setup(post);
    fireEvent.click(screen.getByRole("button", { name: /^Attachments/ }));

    const pickCover = vi.fn();
    const pickPhotos = vi.fn();
    const pickFiles = vi.fn();
    document.querySelector<HTMLInputElement>('input[type="file"][accept="image/*"]:not([multiple])')!.click = pickCover;
    document.querySelector<HTMLInputElement>('input[type="file"][accept="image/*"][multiple]')!.click = pickPhotos;
    document.querySelector<HTMLInputElement>('input[type="file"][multiple]:not([accept])')!.click = pickFiles;

    expect(screen.queryByRole("button", { name: "Add more" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: coverAction }));
    expect(pickCover).toHaveBeenCalledTimes(1);
    expect(pickPhotos).not.toHaveBeenCalled();
    expect(pickFiles).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Add photos" }));
    expect(pickCover).toHaveBeenCalledTimes(1);
    expect(pickPhotos).toHaveBeenCalledTimes(1);
    expect(pickFiles).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    expect(pickCover).toHaveBeenCalledTimes(1);
    expect(pickPhotos).toHaveBeenCalledTimes(1);
    expect(pickFiles).toHaveBeenCalledTimes(1);
  });

  it("does not re-notify people who have already seen the post", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(screen.queryByRole("switch", { name: /send push notification/i })).not.toBeInTheDocument();
  });

  it("saves the edit against the same post, keeping its photos and files", async () => {
    mocks.save.mockResolvedValue("news-1");
    setup();
    fireEvent.change(screen.getByDisplayValue("Wicket Keeping 2026–27"), {
      target: { value: "Wicket Keeping moved to Fridays" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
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
    expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "New post" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(screen.getByRole("button", { name: "Publish" }).closest("[data-news-footer]")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /send push notification/i })).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByDisplayValue("Wicket Keeping 2026–27")).not.toBeInTheDocument();
  });

  it("never offers a mini league audience, even where old ones still exist", () => {
    mocks.targets.miniLeagues = [{ id: "ml-1", name: "Summer Sixes" }];
    mocks.targets.competitions = [{ id: "comp-1", name: "Friday League" }];
    setup(null);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "New post" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    fireEvent.click(screen.getByRole("button", { name: /Audience\s*Whole club\s*Change/ }));
    expect(screen.queryByRole("button", { name: "Mini league" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Whole club" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Selected teams" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Competition" })).toBeInTheDocument();
  });

  it("reviews a team-only post and confirms publication with push off", async () => {
    setup(null);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Training update" } });
    fireEvent.change(screen.getByLabelText("Article"), { target: { value: "Bring gloves." } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    fireEvent.click(screen.getByRole("button", { name: /Audience\s*Whole club\s*Change/ }));
    fireEvent.click(screen.getByRole("button", { name: "Selected teams" }));
    expect(screen.getByRole("button", { name: "Apply audience" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "U12 Lions" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply audience" }));
    expect(screen.getByRole("button", { name: /Audience\s*U12 Lions\s*Change/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Post preview")).toHaveTextContent("Bring gloves.");
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(await screen.findByText("News published")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Audience" })).toHaveTextContent("U12 Lions");
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      title: "Training update", target_team_ids: ["lions"],
    }));
    expect(mocks.notify).toHaveBeenCalledWith("notify_club_news", { _news_id: "new-post", _send_push: false });
  });

  it("confirms a saved post while chat sharing and notifications are still pending", async () => {
    mocks.notify.mockReturnValueOnce(new Promise(() => {}));
    mocks.share.mockReturnValueOnce(new Promise(() => {}));
    setup(null);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Training update" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    expect(await screen.findByText("News published")).toBeInTheDocument();
    expect(mocks.notify).toHaveBeenCalledOnce();
    expect(mocks.share).toHaveBeenCalledOnce();
  });

  it("prepares large photos locally and uploads two attachments together in display order", async () => {
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = () => "blob:training-photo";
      static revokeObjectURL = () => {};
    });
    const largePhoto = new File([new Uint8Array(700_000)], "first.jpg", { type: "image/jpeg" });
    const otherPhoto = new File(["photo"], "second.jpg", { type: "image/jpeg" });
    const preparedPhoto = new File(["smaller"], "first.jpg", { type: "image/jpeg" });
    mocks.compress.mockResolvedValueOnce({ file: preparedPhoto });
    let finishFirst!: (result: { url: string }) => void;
    const firstUpload = new Promise<{ url: string }>(resolve => { finishFirst = resolve; });
    mocks.upload.mockImplementation(({ file }: { file: File }) => file === preparedPhoto
      ? firstUpload
      : Promise.resolve({ url: "https://files.test/second.jpg" }));

    setup(null);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Training update" } });
    const input = document.querySelector('input[type="file"][multiple][accept="image/*"]')!;
    fireEvent.change(input, { target: { files: [largePhoto, otherPhoto] } });
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await waitFor(() => expect(mocks.compress).toHaveBeenCalledWith(largePhoto, expect.any(Object)));
    expect(mocks.upload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const optimisticArticle = await screen.findByRole("article", { name: "Club News article" });
    expect(optimisticArticle).toHaveTextContent("Training update");
    expect(await screen.findByAltText("first.jpg")).toBeInTheDocument();
    expect(screen.queryByText("News published")).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(2));
    expect(mocks.upload).toHaveBeenCalledWith(expect.objectContaining({ file: preparedPhoto }));
    expect(mocks.upload).toHaveBeenCalledWith(expect.objectContaining({ file: otherPhoto }));
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ title: "Training update", attachments: [] }));
    expect(mocks.share).toHaveBeenCalledWith("auto-post-news-to-chat", { body: { newsId: "new-post" } });
    expect(mocks.save).not.toHaveBeenCalled();
    await act(async () => { finishFirst({ url: "https://files.test/first.jpg" }); });
    expect(await screen.findByText("News published")).toBeInTheDocument();
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ id: "new-post" }), expect.objectContaining({
      attachments: [
        expect.objectContaining({ name: "first.jpg", size: preparedPhoto.size, url: "https://files.test/first.jpg" }),
        expect.objectContaining({ name: "second.jpg", url: "https://files.test/second.jpg" }),
      ],
    }), expect.objectContaining({ checkSession: expect.any(Function) }));
  });

  it("returns a stalled photo upload to the author with the draft still intact", async () => {
    mocks.upload.mockReturnValueOnce(new Promise(() => {}));
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = () => "blob:training-photo";
      static revokeObjectURL = () => {};
    });
    setup(null);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Training update" } });
    const input = document.querySelector('input[type="file"][accept="image/*"]')!;
    fireEvent.change(input, { target: { files: [new File(["photo"], "training.jpg", { type: "image/jpeg" })] } });
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByAltText("Post cover")).toBeInTheDocument();

    vi.useFakeTimers();
    try {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Publish" })); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.getByRole("status")).toHaveTextContent("Uploading 1 of 1…");
      expect(screen.getByRole("article", { name: "Club News article" })).toHaveTextContent("Training update");
      expect(screen.getByRole("button", { name: "Back to Club News" })).toBeEnabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(screen.getByRole("alert")).toHaveTextContent("training.jpg: The upload took too long");
      expect(screen.getByAltText("Post cover")).toBeInTheDocument();
      expect(mocks.create).toHaveBeenCalledOnce();
      expect(mocks.save).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "View published post" })).toBeEnabled();
      fireEvent.click(screen.getByRole("button", { name: "Retry uploads" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.getByText("News published")).toBeInTheDocument();
      expect(mocks.create).toHaveBeenCalledOnce();
      expect(mocks.save).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers to check Club news after a stalled write without submitting twice", async () => {
    mocks.create.mockReturnValueOnce({ select: () => ({ single: () => new Promise(() => {}) }) });
    setup(null);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Training update" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));

    vi.useFakeTimers();
    try {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Publish" })); });
      await act(async () => { await vi.advanceTimersByTimeAsync(45_001); });
      expect(screen.getByRole("button", { name: "Check Club News" })).toBeEnabled();
      expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
      expect(mocks.create).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not offer a repeat publish when the write outcome is unknown", async () => {
    mocks.create.mockImplementationOnce(() => { throw new Error("Connection lost"); });
    setup(null);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Training update" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(await screen.findByRole("button", { name: "Check Club News" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
});
