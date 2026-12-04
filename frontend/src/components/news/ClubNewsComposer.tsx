import { writeOnce } from "@/live/clubScope";
import { materializePickedFile, materializePickedFiles } from "@/lib/pickedFiles";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileText, ImagePlus, Loader2, Paperclip, X } from "lucide-react";

import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogFooter,
} from "@/components/ui/responsive-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { MobileCardSelect } from "@/components/MobileCardSelect";
import { supabase } from "@/integrations/supabase/client";
import { withFeatureBackend } from "@/live/featureRouter";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { tryUploadMediaToBlobStore, isIcpMediaUploadUnavailable } from "@/live/mediaUpload";
import { createLiveNewsPost } from "@/live/features/club";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "@/hooks/use-toast";
import {
  saveClubNewsPostEdit,
  useClubTeamsForNews,
  useNewsPublishableClubs,
  type ClubNewsRow,
} from "@/features/news/useClubNews";
import { resolveNewsAudienceTarget, type NewsAudience } from "@/features/news/newsAudience";
import { useNewsAudienceTargets } from "@/features/news/useNewsAudienceTargets";
import { MINI_LEAGUES_ENABLED } from "@/lib/miniLeaguesFeature";
import { setLiveNewsPostTarget } from "@/live/features/club";
import {
  attachmentToken,
  formatFileSize,
  NEWS_ATTACHMENT_MAX_BYTES,
  NEWS_MAX_FILES,
  NEWS_MAX_IMAGES,
  parseNewsAttachments,
  type NewsAttachment,
} from "@/features/news/newsAttachments";
import { SecureImage } from "@/components/SecureImage";



const TITLE_MAX = 120;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Preferred club (usually the active club filter). */
  defaultClubId?: string | null;
  /** When set, the composer edits this existing post instead of publishing a new one. */
  editPost?: ClubNewsRow | null;
}

/**
 * Club News composer. Reuses the existing club-admin role model for
 * permissions, the existing `club-logos` public bucket for images, and the
 * existing notifications pipeline (`notify_club_news`) for the optional push —
 * no new notification infrastructure.
 */
export default function ClubNewsComposer({ open, onOpenChange, defaultClubId, editPost }: Props) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { data: clubs = [] } = useNewsPublishableClubs();

  const initialClub = useMemo(() => {
    if (defaultClubId && clubs.some((c) => c.id === defaultClubId)) return defaultClubId;
    return clubs[0]?.id ?? "";
  }, [defaultClubId, clubs]);

  const [clubId, setClubId] = useState(initialClub);
  const effectiveClubId = clubId || initialClub;
  const { data: teams = [] } = useClubTeamsForNews(effectiveClubId || null);
  const { data: targets } = useNewsAudienceTargets(effectiveClubId || null);
  const competitions = targets?.competitions ?? [];
  const miniLeagues = targets?.miniLeagues ?? [];

  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [audience, setAudience] = useState<NewsAudience>("club");
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [targetId, setTargetId] = useState("");
  const [important, setImportant] = useState(false);
  const [sendPush, setSendPush] = useState(true);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [extraImages, setExtraImages] = useState<Array<{ id: string; file: File; preview: string }>>(
    [],
  );
  const [docFiles, setDocFiles] = useState<Array<{ id: string; file: File }>>([]);
  const [existingImageUrl, setExistingImageUrl] = useState<string | null>(null);
  const [existingAttachments, setExistingAttachments] = useState<NewsAttachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const extraImagesInputRef = useRef<HTMLInputElement>(null);
  const docsInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLTextAreaElement>(null);
  /** Caret position in the body, so "Insert here" lands where the author was typing. */
  const caretRef = useRef<number | null>(null);

  const rememberCaret = () => {
    const el = contentRef.current;
    if (el) caretRef.current = el.selectionStart ?? el.value.length;
  };

  /**
   * Places an inline token for this item at the last known caret position.
   * The token is what makes the image/file render inside that section of the
   * article body rather than in the trailing list.
   */
  const insertAtCaret = (id: string, label: string) => {
    const token = attachmentToken(id);
    setContent((prev) => {
      if (prev.includes(token)) return prev;
      const at = Math.min(caretRef.current ?? prev.length, prev.length);
      const before = prev.slice(0, at).replace(/\s+$/, "");
      const after = prev.slice(at).replace(/^\s+/, "");
      const next = `${before}${before ? "\n\n" : ""}${token}${after ? `\n\n${after}` : "\n"}`;
      caretRef.current = next.indexOf(token) + token.length;
      return next;
    });
    toast({ title: "Placed in article", description: `${label} will appear at that point.` });
  };

  const removeToken = (id: string) =>
    setContent((prev) =>
      prev.replace(attachmentToken(id), "").replace(/\n{3,}/g, "\n\n"),
    );

  const reset = () => {
    setTitle("");
    setContent("");
    setAudience("club");
    setTeamIds([]);
    setTargetId("");
    setImportant(false);
    setSendPush(true);
    setImageFile(null);
    setImagePreview(null);
    setExtraImages([]);
    setDocFiles([]);
    setExistingImageUrl(null);
    setExistingAttachments([]);
    caretRef.current = null;
  };

  /**
   * Editing loads the saved post into the same form; publishing keeps whatever
   * the author had typed. The marker stops a re-open from throwing away
   * in-progress changes.
   */
  const seededRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open) return;
    if (editPost) {
      if (seededRef.current === editPost.id) return;
      seededRef.current = editPost.id;
      const teamIds = editPost.target_team_ids ?? [];
      if (editPost.target_competition_id) {
        setAudience("competition");
        setTargetId(editPost.target_competition_id);
        setTeamIds([]);
      } else if (editPost.target_mini_league_id) {
        setAudience("mini_league");
        setTargetId(editPost.target_mini_league_id);
        setTeamIds([]);
      } else if (teamIds.length > 0) {
        setAudience("teams");
        setTeamIds(teamIds);
        setTargetId("");
      } else {
        setAudience("club");
        setTeamIds([]);
        setTargetId("");
      }
      setTitle(editPost.title);
      setContent(editPost.content || "");
      setImportant(editPost.is_important);
      // An edit must not re-notify people who have already seen the post.
      setSendPush(false);
      setImageFile(null);
      setImagePreview(null);
      setExtraImages([]);
      setDocFiles([]);
      setExistingImageUrl(editPost.image_url ?? null);
      setExistingAttachments(parseNewsAttachments(editPost.attachments));
      caretRef.current = null;
      return;
    }
    if (seededRef.current === null) return;
    seededRef.current = null;
    reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editPost]);

  const dropExistingAttachment = (item: NewsAttachment) => {
    if (item.anchor) removeToken(item.anchor);
    setExistingAttachments((prev) => prev.filter((a) => a !== item));
  };

  const placeExistingAttachment = (item: NewsAttachment) => {
    const anchor = item.anchor ?? crypto.randomUUID();
    setExistingAttachments((prev) => prev.map((a) => (a === item ? { ...a, anchor } : a)));
    insertAtCaret(anchor, item.name);
  };

  const unplaceExistingAttachment = (item: NewsAttachment) => {
    if (item.anchor) removeToken(item.anchor);
    setExistingAttachments((prev) => prev.map((a) => (a === item ? { ...a, anchor: null } : a)));
  };

  const tooBig = (file: File) => {
    if (file.size <= NEWS_ATTACHMENT_MAX_BYTES) return false;
    toast({
      title: "File too large",
      description: `${file.name} is over ${formatFileSize(NEWS_ATTACHMENT_MAX_BYTES)}.`,
      variant: "destructive",
    });
    return true;
  };

  const pickImage = (file: File | null) => {
    if (file && tooBig(file)) return;
    setImageFile(file);
    setImagePreview(file ? URL.createObjectURL(file) : null);
  };

  const addExtraImages = (files: File[]) => {
    const accepted = files.filter((f) => !tooBig(f));
    setExtraImages((prev) =>
      [
        ...prev,
        ...accepted.map((file) => ({
          id: crypto.randomUUID(),
          file,
          preview: URL.createObjectURL(file),
        })),
      ].slice(0, NEWS_MAX_IMAGES),
    );
  };

  const addDocFiles = (files: File[]) => {
    const accepted = files.filter((f) => !tooBig(f));
    setDocFiles((prev) =>
      [...prev, ...accepted.map((file) => ({ id: crypto.randomUUID(), file }))].slice(
        0,
        NEWS_MAX_FILES,
      ),
    );
  };


  const uploadToBucket = async (file: File, clubIdForPath: string) => {
    const ext = file.name.split(".").pop() || "bin";
    // Must use the clubs/<clubId>/ prefix: the blob store's club-wide read
    // grant is derived from that prefix — news/<clubId>/ paths would upload
    // fine but be undecryptable for other club members.
    const path = `clubs/${clubIdForPath}/news/${crypto.randomUUID()}.${ext}`;
    // ICP blob store: when configured + II session, bytes go on-chain. The
    // blob-store path already works end-to-end once a canister id is
    // configured in Placement Settings; with none configured there is no
    // II-safe fallback (a raw Supabase Storage upload has no auth), so fail
    // loudly instead of silently diverting news attachments to Supabase.
    const blobUpload = await tryUploadMediaToBlobStore({
      storagePath: path,
      file,
      mime: file.type || "application/octet-stream",
    });
    if (blobUpload) return blobUpload.url;
    if (resolveAuthBackend() === "icp") {
      throw new Error("Media uploads are not available yet for Internet Identity accounts");
    }
    const { error: upErr } = await supabase.storage
      .from("club-logos")
      .upload(path, file, { upsert: false, contentType: file.type || undefined });
    if (upErr) throw upErr;
    return supabase.storage.from("club-logos").getPublicUrl(path).data.publicUrl;
  };


  const existingImages = existingAttachments.filter((a) => a.kind === "image");
  const existingFiles = existingAttachments.filter((a) => a.kind !== "image");

  // Who the post can be addressed to. Mini leagues are switched off app-wide,
  // so they are never offered here even where old ones still exist.
  const audienceOptions: Array<{ key: NewsAudience; label: string }> = [
    { key: "club", label: "Entire club" },
    { key: "teams", label: "Selected teams" },
    ...(competitions.length > 0
      ? [{ key: "competition" as NewsAudience, label: "Competition" }]
      : []),
    ...(MINI_LEAGUES_ENABLED && miniLeagues.length > 0
      ? [{ key: "mini_league" as NewsAudience, label: "Mini league" }]
      : []),
  ];
  const audienceGrid =
    audienceOptions.length === 2
      ? "grid-cols-2"
      : audienceOptions.length === 4
        ? "grid-cols-4"
        : "grid-cols-3";

  const publish = useMutation({
    mutationFn: async () => {
      const miniLeagueId = audience === "mini_league" ? targetId : "";
      const competitionId = audience === "competition" ? targetId : "";
      const selectedCompetition = competitions.find((item) => item.id === competitionId);
      const target = resolveNewsAudienceTarget({
        audience,
        clubId: effectiveClubId,
        teamIds,
        miniLeagueId,
        competitionId,
        competitionClubId: selectedCompetition?.organizer_club_id,
      });
      const postClubId = target.clubId;
      if (!title.trim()) throw new Error("Add a title");
      if (audience === "teams" && teamIds.length === 0) {
        throw new Error("Select at least one team");
      }
      if ((audience === "competition" || audience === "mini_league") && !targetId) {
        throw new Error(audience === "competition" ? "Select a competition" : "Select a mini league");
      }

      // An edit keeps the saved header unless the author picks a new one.
      let imageUrl: string | null = existingImageUrl;
      if (imageFile) {
        imageUrl = await uploadToBucket(imageFile, postClubId);
      }

      const body = content.trim();
      const attachments: NewsAttachment[] = [];
      for (const item of extraImages) {
        attachments.push({
          kind: "image",
          url: await uploadToBucket(item.file, postClubId),
          name: item.file.name,
          size: item.file.size,
          mimeType: item.file.type || null,
          anchor: body.includes(attachmentToken(item.id)) ? item.id : null,
        });
      }
      for (const item of docFiles) {
        attachments.push({
          kind: "file",
          url: await uploadToBucket(item.file, postClubId),
          name: item.file.name,
          size: item.file.size,
          mimeType: item.file.type || null,
          anchor: body.includes(attachmentToken(item.id)) ? item.id : null,
        });
      }


      // Editing writes the same post in place instead of publishing a new one.
      if (editPost) {
        await saveClubNewsPostEdit(editPost, {
          title: title.trim().slice(0, TITLE_MAX),
          content: body,
          imageUrl,
          targetTeamIds: target.targetTeamIds,
          targetMiniLeagueId: target.targetMiniLeagueId,
          targetCompetitionId: target.targetCompetitionId,
          isImportant: important,
          sendPush,
          attachments: [...existingAttachments, ...attachments],
        });
        return editPost.id;
      }

      // Capture the routing decision so post-publish Supabase-only steps can
      // be skipped when the post went to the canister.
      let isIcpBackend = false;
      const data = await withFeatureBackend("news", {
        supabase: async () => {
          const { data, error } = await supabase
            .from("club_news")
            .insert({
              club_id: postClubId,
              title: title.trim().slice(0, TITLE_MAX),
              content: content.trim(),
              image_url: imageUrl,
              author_id: user?.id ?? null,
              target_team_ids: target.targetTeamIds,
              target_mini_league_id: target.targetMiniLeagueId,
              target_competition_id: target.targetCompetitionId,
              is_important: important,
              attachments: attachments as unknown as never,
            })
            .select("id")

            .single();
          if (error) throw error;
          return data;
        },
        icp: async (ctx) => {
          isIcpBackend = true;
          // The canister news post carries the full Supabase shape —
          // header image, team targeting, importance and attachments.
          // Push notifications and the chat share below stay Supabase-only.
          const post = await createLiveNewsPost(
            ctx,
            postClubId,
            title.trim().slice(0, TITLE_MAX),
            content.trim(),
            "published",
            {
              targetTeamIds: target.targetTeamIds,
              targetMiniLeagueId: target.targetMiniLeagueId,
              targetCompetitionId: target.targetCompetitionId,
              sendPush,
              isImportant: important,
              imageUrl,
              attachments: attachments.map((a) => ({
                kind: a.kind,
                url: a.url,
                name: a.name,
                size: a.size ?? 0,
                mimeType: a.mimeType ?? null,
                anchor: a.anchor ?? null,
              })),
            },
          );
          if (audience === "competition" || audience === "mini_league") {
            await setLiveNewsPostTarget(ctx, post.id, audience, targetId);
          }
          return { id: post.id };
        },
      }, writeOnce({ clubId: postClubId }));

      // Notification fan-out and the chat share are Supabase-only (the
      // notification canister handles ICP fan-out separately); skip them when
      // the post went to the canister to avoid Supabase RPCs on canister ids.
      if (isIcpBackend) return data.id;

      // notify_club_news resolves club, team, mini-league and competition
      // audiences server-side from the stored post targets.
      const notificationResult = await supabase.rpc("notify_club_news", { _news_id: data.id, _send_push: sendPush });
      const notifyErr = notificationResult.error;
      if (notifyErr) {
        // The post is published; notification failure must not lose the post.
        console.warn("[ClubNews] notify failed", notifyErr.message);
      }

      // Share the post in the relevant chat: club chat for whole-club news,
      // each targeted team's chat for team-specific news. Idempotent server
      // side, and a failure here must never lose the published post.
      if (audience === "club" || audience === "teams") try {
        const { error: chatErr } = await supabase.functions.invoke(
          "auto-post-news-to-chat",
          { body: { newsId: data.id } },
        );
        if (chatErr) console.warn("[ClubNews] chat post failed", chatErr.message);
      } catch (chatErr) {
        console.warn("[ClubNews] chat post failed", chatErr);
      }

      return data.id;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["club-news"] });
      queryClient.invalidateQueries({ queryKey: ["club-news-post"] });
      toast(
        editPost
          ? { title: "News updated", description: "Members see the changes now." }
          : { title: "News published", description: "Members can see it now." },
      );
      reset();
      onOpenChange(false);
    },
    onError: (e: unknown) => {
      toast({
        title: editPost ? "Couldn't save changes" : "Couldn't publish",
        description: e instanceof Error && /NotReadable|could not be read/i.test(`${e.name} ${e.message}`) ? "A photo or file could no longer be read from your phone. Remove it, pick it again and publish." : e instanceof Error ? e.message : "Please try again.",
        variant: "destructive",
      });
    },
  });

  return (
    <ResponsiveDialog keyboardSafe open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="sm:max-w-lg sm:max-h-[90dvh] sm:flex sm:flex-col">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{editPost ? "Edit club news" : "New club news"}</ResponsiveDialogTitle>
        </ResponsiveDialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pb-2 pt-1 sm:px-1">
          {clubs.length > 1 && (
            <MobileCardSelect
              label="Club"
              value={effectiveClubId}
              onValueChange={setClubId}
              options={clubs.map((c) => ({ value: c.id, label: c.name }))}
              placeholder="Select club"
            />
          )}

          <div className="space-y-1.5">
            <Label htmlFor="news-title">Title</Label>
            <Input
              id="news-title"
              value={title}
              maxLength={TITLE_MAX}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Wicket Keeping 2026–27"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="news-content">Content</Label>
            <Textarea
              ref={contentRef}
              id="news-content"
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                caretRef.current = e.target.selectionStart;
              }}
              onSelect={rememberCaret}
              onKeyUp={rememberCaret}
              onClick={rememberCaret}
              onBlur={rememberCaret}
              rows={6}
              placeholder="What do members need to know?"
            />
            <p className="text-xs text-muted-foreground">
              Add images or files below, then tap their <span className="font-medium text-foreground">Insert here</span> button to place them where your cursor is in the content.
            </p>
          </div>


          <div className="space-y-1.5">
            <Label>Header image (optional)</Label>
            {(imagePreview || existingImageUrl) && (
              <div className="relative w-full overflow-hidden rounded-lg border">
                {imagePreview ? (
                  <img src={imagePreview} alt="News image preview" className="h-32 w-full object-cover" />
                ) : (
                  <SecureImage
                    src={existingImageUrl ?? ""}
                    alt="News image preview"
                    className="h-32 w-full object-cover"
                  />
                )}
                <Button
                  type="button"
                  size="icon"
                  variant="secondary"
                  className="absolute right-2 top-2 h-9 w-9"
                  onClick={() => {
                    pickImage(null);
                    setExistingImageUrl(null);
                  }}
                  aria-label="Remove image"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            )}
            {!imagePreview && !isIcpMediaUploadUnavailable() && (
              <Button
                type="button"
                variant="outline"
                className="w-full"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus className="mr-2 h-4 w-4" /> {existingImageUrl ? "Replace image" : "Add image"}
              </Button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (!f) { pickImage(null); return; } void materializePickedFile(f).then(pickImage, (err) => toast({ title: "Couldn't add file", description: (err as Error).message, variant: "destructive" })); }}
            />
          </div>

          <div className="space-y-1.5">
            <Label>More images (optional)</Label>
            {existingImages.length > 0 && (
              <div className="grid grid-cols-3 gap-2">
                {existingImages.map((item) => {
                  const placed = !!item.anchor && content.includes(attachmentToken(item.anchor));
                  return (
                    <div key={item.url} className="space-y-1">
                      <div className="relative overflow-hidden rounded-lg border">
                        <SecureImage src={item.url} alt="" className="h-20 w-full object-cover" />
                        <Button
                          type="button"
                          size="icon"
                          variant="secondary"
                          className="absolute right-1 top-1 h-8 w-8"
                          onClick={() => dropExistingAttachment(item)}
                          aria-label={`Remove ${item.name}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant={placed ? "secondary" : "outline"}
                        className="h-9 w-full px-1 text-xs"
                        onClick={() =>
                          placed ? unplaceExistingAttachment(item) : placeExistingAttachment(item)
                        }
                      >
                        {placed ? "Unplace" : "Insert here"}
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
            {extraImages.length > 0 && (
              <div className="grid grid-cols-3 gap-2">
                {extraImages.map((item, i) => {
                  const placed = content.includes(attachmentToken(item.id));
                  return (
                    <div key={item.id} className="space-y-1">
                      <div className="relative overflow-hidden rounded-lg border">
                        <img src={item.preview} alt="" className="h-20 w-full object-cover" />
                        <Button
                          type="button"
                          size="icon"
                          variant="secondary"
                          className="absolute right-1 top-1 h-8 w-8"
                          onClick={() => {
                            removeToken(item.id);
                            setExtraImages((prev) => prev.filter((_, idx) => idx !== i));
                          }}
                          aria-label={`Remove ${item.file.name}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant={placed ? "secondary" : "outline"}
                        className="h-9 w-full px-1 text-xs"
                        onClick={() =>
                          placed ? removeToken(item.id) : insertAtCaret(item.id, item.file.name)
                        }
                      >
                        {placed ? "Unplace" : "Insert here"}
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}

            {!isIcpMediaUploadUnavailable() && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={extraImages.length >= NEWS_MAX_IMAGES}
              onClick={() => extraImagesInputRef.current?.click()}
            >
              <ImagePlus className="mr-2 h-4 w-4" />
              {extraImages.length >= NEWS_MAX_IMAGES ? "Image limit reached" : "Add more images"}
            </Button>
            )}
            {extraImages.length === 0 && (
              <p className="text-xs text-muted-foreground">
                Uploaded images will show an <span className="font-medium text-foreground">Insert here</span> option.
              </p>
            )}
            <input
              ref={extraImagesInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                void materializePickedFiles(e.target.files ?? []).then(addExtraImages, (err) => toast({ title: "Couldn't add file", description: (err as Error).message, variant: "destructive" }));
                e.currentTarget.value = "";
              }}
            />
          </div>

          <div className="space-y-1.5">
            <Label>Attachments (optional)</Label>
            {existingFiles.length > 0 && (
              <div className="space-y-2">
                {existingFiles.map((item) => {
                  const placed = !!item.anchor && content.includes(attachmentToken(item.anchor));
                  return (
                    <div key={item.url} className="flex items-center gap-2 rounded-lg border px-3 py-2">
                      <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm">{item.name}</p>
                        {formatFileSize(item.size) && (
                          <p className="text-xs text-muted-foreground">{formatFileSize(item.size)}</p>
                        )}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant={placed ? "secondary" : "outline"}
                        className="h-9 px-3 text-xs"
                        onClick={() =>
                          placed ? unplaceExistingAttachment(item) : placeExistingAttachment(item)
                        }
                      >
                        {placed ? "Unplace" : "Insert here"}
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-9 w-9 shrink-0"
                        onClick={() => dropExistingAttachment(item)}
                        aria-label={`Remove ${item.name}`}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
            {docFiles.length > 0 && (
              <div className="space-y-2">
                {docFiles.map((item, i) => {
                  const placed = content.includes(attachmentToken(item.id));
                  return (
                    <div key={item.id} className="flex items-center gap-2 rounded-lg border px-3 py-2">
                      <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm">{item.file.name}</p>
                        {formatFileSize(item.file.size) && (
                          <p className="text-xs text-muted-foreground">
                            {formatFileSize(item.file.size)}
                          </p>
                        )}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant={placed ? "secondary" : "outline"}
                        className="h-9 px-3 text-xs"
                        onClick={() =>
                          placed ? removeToken(item.id) : insertAtCaret(item.id, item.file.name)
                        }
                      >
                        {placed ? "Unplace" : "Insert here"}
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-9 w-9 shrink-0"
                        onClick={() => {
                          removeToken(item.id);
                          setDocFiles((prev) => prev.filter((_, idx) => idx !== i));
                        }}
                        aria-label={`Remove ${item.file.name}`}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}

            {!isIcpMediaUploadUnavailable() && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={docFiles.length >= NEWS_MAX_FILES}
              onClick={() => docsInputRef.current?.click()}
            >
              <Paperclip className="mr-2 h-4 w-4" />
              {docFiles.length >= NEWS_MAX_FILES ? "File limit reached" : "Attach files"}
            </Button>
            )}
            <p className="text-xs text-muted-foreground">
              PDFs, documents or spreadsheets up to {formatFileSize(NEWS_ATTACHMENT_MAX_BYTES)} each.
            </p>
            {docFiles.length === 0 && (
              <p className="text-xs text-muted-foreground">
                Uploaded files will show an <span className="font-medium text-foreground">Insert here</span> option.
              </p>
            )}
            <input
              ref={docsInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                void materializePickedFiles(e.target.files ?? []).then(addDocFiles, (err) => toast({ title: "Couldn't add file", description: (err as Error).message, variant: "destructive" }));
                e.currentTarget.value = "";
              }}
            />
          </div>


          <div className="space-y-2">
            <Label>Who's this for?</Label>
            <div className={`grid gap-2 ${audienceGrid}`}>
              {audienceOptions.map((o) => (
                <button
                  key={o.key}
                  type="button"
                  onClick={() => {
                    setAudience(o.key);
                    setTargetId("");
                  }}
                  className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                    audience === o.key
                      ? "border-primary bg-primary/5 text-foreground"
                      : "border-border text-muted-foreground hover:bg-muted/40"
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
            {(audience === "competition" || audience === "mini_league") && (
              <MobileCardSelect
                label={audience === "competition" ? "Competition" : "Mini league"}
                value={targetId}
                onValueChange={setTargetId}
                options={(audience === "competition" ? competitions : miniLeagues).map((x) => ({
                  value: x.id,
                  label: x.name,
                }))}
                placeholder={audience === "competition" ? "Select competition" : "Select mini league"}
              />
            )}
            {audience === "teams" && (
              <div className="max-h-40 space-y-2 overflow-y-auto rounded-lg border p-3">
                {teams.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No teams in this club.</p>
                ) : (
                  teams.map((t) => (
                    <label key={t.id} className="flex min-h-9 cursor-pointer items-center gap-3 text-sm">
                      <Checkbox
                        checked={teamIds.includes(t.id)}
                        onCheckedChange={() =>
                          setTeamIds((prev) =>
                            prev.includes(t.id) ? prev.filter((x) => x !== t.id) : [...prev, t.id],
                          )
                        }
                      />
                      <span>{t.name}</span>
                    </label>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">Mark as important</p>
              <p className="text-xs text-muted-foreground">Shows an Important badge</p>
            </div>
            <Switch checked={important} onCheckedChange={setImportant} aria-label="Mark as important" />
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">Send push notification</p>
              <p className="text-xs text-muted-foreground">Notify the selected audience</p>
            </div>
            <Switch
              checked={sendPush}
              onCheckedChange={setSendPush}
              aria-label="Send push notification"
            />
          </div>
        </div>

        <ResponsiveDialogFooter className="grid grid-cols-2 gap-2 border-t pt-3 sm:flex sm:gap-2 sm:border-0 sm:pt-0">
          <Button variant="outline" className="h-11 sm:h-10" onClick={() => onOpenChange(false)} disabled={publish.isPending}>
            Cancel
          </Button>
          <Button className="h-11 sm:h-10" onClick={() => publish.mutate()} disabled={publish.isPending || !title.trim()}>
            {publish.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {editPost ? "Save changes" : "Publish"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
