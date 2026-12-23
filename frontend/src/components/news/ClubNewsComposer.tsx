import { writeOnce } from "@/live/clubScope";
import { materializePickedFiles } from "@/lib/pickedFiles";
import { compressImage } from "@/lib/imageCompression";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronRight, FileText, ImagePlus, Loader2, Paperclip, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import NewsArticleBody from "./NewsArticleBody";
import { NewsImageButton } from "./NewsAttachments";

import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogTitle,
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
import {
  dropPendingClubNews, hasPendingClubNews, pendingClubNewsPath, recordPendingClubNews, updatePendingClubNews,
  type NewsDraft, type NewsDraftFile, type PendingClubNews, type NewsUploadCache, type UploadedNewsAttachment,
} from "@/features/news/pendingClubNews";
import { MINI_LEAGUES_ENABLED } from "@/lib/miniLeaguesFeature";
import { setLiveNewsPostTarget } from "@/live/features/club";
import {
  attachmentToken,
  formatFileSize,
  NEWS_ATTACHMENT_MAX_BYTES,
  NEWS_MEDIA_PENDING_TOKEN,
  NEWS_MAX_FILES,
  NEWS_MAX_IMAGES,
  parseNewsAttachments,
  type NewsAttachment,
} from "@/features/news/newsAttachments";
import { SecureImage } from "@/components/SecureImage";



const TITLE_MAX = 120;
const NEWS_ATTACHMENT_TIMEOUT_MS = 60_000;
const NEWS_WRITE_TIMEOUT_MS = 45_000;
const NEWS_UPLOAD_BATCH_SIZE = 2;
const NEWS_PHOTO_PREPARATION_WAIT_MS = 500;
const NEWS_PHOTO_COMPRESSION_MIN_BYTES = 512 * 1024;

async function withPublishDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(message));
        controller.abort();
      }, timeoutMs);
    });
    return await Promise.race([run(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

const draftPrefix = ["club-news-composer-draft"] as const;
type Step = "write" | "add" | "attachments" | "review" | "audience" | "leave";
const stepTitles: Record<Step, string> = {
  write: "New club news", add: "Add photo or file", attachments: "Attachments",
  review: "Review post", audience: "Choose audience", leave: "Keep this draft?",
};

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Preferred club (usually the active club filter). */
  defaultClubId?: string | null;
  /** When set, the composer edits this existing post instead of publishing a new one. */
  editPost?: ClubNewsRow | null;
  recovery?: PendingClubNews;
}

/**
 * Club News composer. Reuses the existing club-admin role model for
 * permissions, the existing `club-logos` public bucket for images, and the
 * existing notifications pipeline (`notify_club_news`) for the optional push —
 * no new notification infrastructure.
 */
export default function ClubNewsComposer({ open, onOpenChange, defaultClubId, editPost, recovery }: Props) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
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
  const [sendPush, setSendPush] = useState(false);
  const [step, setStep] = useState<Step>("write");
  const [previousStep, setPreviousStep] = useState<Step>("write");
  const [showPlacement, setShowPlacement] = useState(false);
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const [publishError, setPublishError] = useState("");
  const [uploadProgress, setUploadProgress] = useState("");
  const audienceBeforeEdit = useRef<Pick<NewsDraft, "audience" | "teamIds" | "targetId">>();
  const draftKey = [...draftPrefix, user?.id, editPost?.id ?? recovery?.id ?? defaultClubId ?? null];
  const bodyRef = useRef<HTMLDivElement>(null);
  const objectUrls = useRef(new Set<string>());
  const uploadedFiles = useRef<NewsUploadCache>(new WeakMap());
  const preparedPhotos = useRef(new WeakMap<File, Promise<File>>());
  const photoPreparationQueue = useRef(Promise.resolve());
  const submissionStarted = useRef(false);
  const publishing = useRef(false);
  const createPreview = (file: File) => {
    const url = URL.createObjectURL(file);
    objectUrls.current.add(url);
    return url;
  };
  const clearPreviews = () => {
    objectUrls.current.forEach(url => URL.revokeObjectURL(url));
    objectUrls.current.clear();
  };
  useEffect(() => () => {
    objectUrls.current.forEach(url => URL.revokeObjectURL(url));
    objectUrls.current.clear();
    seededRef.current = null;
  }, []);
  useEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = 0; }, [step]);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [extraImages, setExtraImages] = useState<Array<{ id: string; file: File; preview: string }>>(
    [],
  );
  const [docFiles, setDocFiles] = useState<Array<NewsDraftFile & { preview: string }>>([]);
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
    clearPreviews();
    uploadedFiles.current = new WeakMap();
    submissionStarted.current = false;
    setPublishError("");
    setOutcomeUnknown(false);
    setShowPlacement(false);
    setTitle("");
    setContent("");
    setAudience("club");
    setTeamIds([]);
    setTargetId("");
    setImportant(false);
    setSendPush(false);
    setImageFile(null);
    setImagePreview(null);
    setExtraImages([]);
    setDocFiles([]);
    setExistingImageUrl(null);
    setExistingAttachments([]);
    caretRef.current = null;
  };

  const seededRef = useRef<string | null>(null);
  const draftScope = JSON.stringify(draftKey);
  useEffect(() => {
    if (!open) {
      seededRef.current = null;
      return;
    }
    if (seededRef.current === draftScope) return;
    seededRef.current = draftScope;
    reset();
    setStep("write");
    const saved = user?.id ? queryClient.getQueryData<NewsDraft>(draftKey) ?? recovery?.draft : undefined;
    if (saved) {
      setClubId(saved.clubId);
      setTitle(saved.title);
      setContent(saved.content);
      setAudience(saved.audience);
      setTeamIds(saved.teamIds);
      setTargetId(saved.targetId);
      setImportant(saved.important);
      setSendPush(!editPost && saved.sendPush);
      setImageFile(saved.imageFile);
      setImagePreview(saved.imageFile ? createPreview(saved.imageFile) : null);
      setExtraImages(saved.extraImages.map(item => ({ ...item, preview: createPreview(item.file) })));
      setDocFiles(saved.docFiles.map(item => ({ ...item, preview: createPreview(item.file) })));
      setExistingImageUrl(saved.existingImageUrl);
      setExistingAttachments(saved.existingAttachments);
      setOutcomeUnknown(saved.outcomeUnknown);
      return;
    }
    setClubId(editPost?.club_id ?? initialClub);
    if (!editPost) return;
    const selectedTeams = editPost.target_team_ids ?? [];
    setAudience(editPost.target_competition_id ? "competition" : editPost.target_mini_league_id
      ? "mini_league" : selectedTeams.length ? "teams" : "club");
    setTargetId(editPost.target_competition_id ?? editPost.target_mini_league_id ?? "");
    setTeamIds(selectedTeams);
    setTitle(editPost.title);
    setContent((editPost.content || "").replace(NEWS_MEDIA_PENDING_TOKEN, ""));
    setImportant(editPost.is_important);
    setExistingImageUrl(editPost.image_url ?? null);
    setExistingAttachments(parseNewsAttachments(editPost.attachments));
    // Seed once per account/post and leave edits intact when query data refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draftScope, editPost, initialClub, recovery]);

  useEffect(() => {
    if (!open) return;
    const photos = imageFile ? [imageFile, ...extraImages.map(item => item.file)] : extraImages.map(item => item.file);
    for (const photo of photos) {
      if (photo.type !== "image/jpeg" || photo.size < NEWS_PHOTO_COMPRESSION_MIN_BYTES || preparedPhotos.current.has(photo)) continue;
      // Decode one large phone photo at a time to avoid holding several full-size canvases.
      const prepared = photoPreparationQueue.current.then(async () => {
        const result = await compressImage(photo, { maxWidth: 1600, maxHeight: 1600, quality: 0.82 });
        return result.file.size < photo.size ? result.file : photo;
      }).catch(() => photo);
      preparedPhotos.current.set(photo, prepared);
      photoPreparationQueue.current = prepared.then(() => {});
    }
  }, [open, imageFile, extraImages]);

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
    setImagePreview(file ? createPreview(file) : null);
  };

  const addExtraImages = (files: File[]) => {
    const accepted = files.filter((f) => !tooBig(f));
    setExtraImages((prev) =>
      [
        ...prev,
        ...accepted.slice(0, Math.max(0, NEWS_MAX_IMAGES - existingImages.length - prev.length)).map((file) => ({
          id: crypto.randomUUID(),
          file,
          preview: createPreview(file),
        })),
      ].slice(0, NEWS_MAX_IMAGES),
    );
  };

  const addDocFiles = (files: File[]) => {
    const accepted = files.filter((f) => !tooBig(f));
    setDocFiles((prev) =>
      [...prev, ...accepted.slice(0, Math.max(0, NEWS_MAX_FILES - existingFiles.length - prev.length)).map((file) => ({ id: crypto.randomUUID(), file, preview: createPreview(file) }))].slice(
        0,
        NEWS_MAX_FILES,
      ),
    );
  };


  const sendMedia = async (file: File, clubIdForPath: string) => {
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


  const uploadToBucket = (file: File, destination: string, cache: typeof uploadedFiles.current, checkSession: () => void) => {
    let uploads = cache.get(file);
    if (!uploads) {
      uploads = new Map<string, Promise<UploadedNewsAttachment>>();
      cache.set(file, uploads);
    }
    const uploadsForClub = uploads;
    const cached = uploadsForClub.get(destination);
    if (cached) return cached;
    const pending = (async () => {
      const prepared = preparedPhotos.current.get(file);
      // Reuse preparation while the author writes or reviews. If it is still
      // queued, start the upload promptly with the original file.
      const photo = prepared
        ? await withPublishDeadline(() => prepared, NEWS_PHOTO_PREPARATION_WAIT_MS, "Photo preparation pending").catch(() => file)
        : file;
      checkSession();
      const url = await withPublishDeadline(
        () => sendMedia(photo, destination),
        NEWS_ATTACHMENT_TIMEOUT_MS,
        "The upload took too long. Try again or remove this attachment.",
      );
      return { url, size: photo.size, mimeType: photo.type || null };
    })().catch(error => {
      uploadsForClub.delete(destination);
      const reason = error instanceof Error ? error.message : "Please try again.";
      throw new Error(`${file.name}: ${reason}`);
    });
    uploadsForClub.set(destination, pending);
    return pending;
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
  const selectedCompetition = competitions.find(item => item.id === targetId);
  const selectedLeague = miniLeagues.find(item => item.id === targetId);
  const clubLabel = clubs.find(item => item.id === effectiveClubId)?.name;
  const selectedTeamNames = teamIds.map(id => teams.find(team => team.id === id)?.name);
  const audienceLabel = audience === "teams"
    ? teamIds.length && selectedTeamNames.every(Boolean) ? selectedTeamNames.join(", ") : "Select teams"
    : audience === "competition" ? selectedCompetition?.name ?? "Select a competition"
      : audience === "mini_league" ? selectedLeague?.name ?? "Select a mini league" : "Whole club";
  const audienceReady = audience === "competition" ? !!selectedCompetition?.organizer_club_id
    : !!effectiveClubId && clubs.some(club => club.id === effectiveClubId) &&
      (audience === "club" || (audience === "teams" ? !!teamIds.length && selectedTeamNames.every(Boolean) : !!selectedLeague));
  const mediaAvailable = !isIcpMediaUploadUnavailable();
  const attachmentCount = Number(!!(imagePreview || existingImageUrl)) + extraImages.length + docFiles.length + existingAttachments.length;

  const publishNews = async (
    onProgress: (message: string) => void,
    onWriteStarted: () => void,
    checkSession: () => void,
  ) => {
    const uploadCache = uploadedFiles.current;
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

    const body = content.trim();
    const items = [
      ...extraImages.map(item => ({ ...item, kind: "image" as const })),
      ...docFiles.map(item => ({ ...item, kind: "file" as const })),
    ];
    const filesToUpload = items.map(item => item.file);
    if (imageFile) filesToUpload.unshift(imageFile);

    const results: UploadedNewsAttachment[] = [];
    const uploadedMedia = () => ({
      imageUrl: imageFile ? results[0]?.url ?? null : existingImageUrl,
      attachments: items.flatMap((item, index): NewsAttachment[] => {
        const uploaded = results[index + Number(!!imageFile)];
        return uploaded ? [{
          ...uploaded,
          kind: item.kind,
          name: item.file.name,
          anchor: body.includes(attachmentToken(item.id)) ? item.id : null,
        }] : [];
      }),
    });
    const uploadMedia = async (commitBatch?: (final: boolean) => Promise<void>) => {
      for (let offset = results.length; offset < filesToUpload.length; offset += NEWS_UPLOAD_BATCH_SIZE) {
        const batch = filesToUpload.slice(offset, offset + NEWS_UPLOAD_BATCH_SIZE);
        const first = offset + 1;
        const last = offset + batch.length;
        onProgress(`Uploading ${first === last ? first : `${first}–${last}`} of ${filesToUpload.length}…`);
        results.push(...await Promise.all(batch.map(file => uploadToBucket(file, postClubId, uploadCache, checkSession))));
        checkSession();
        try {
          await commitBatch?.(last === filesToUpload.length);
        } catch (error) {
          results.splice(offset);
          throw error;
        }
      }
      checkSession();
      return uploadedMedia();
    };
    const headline = title.trim().slice(0, TITLE_MAX);
    const details = {
      title: headline,
      content: body,
      targetTeamIds: target.targetTeamIds,
      targetMiniLeagueId: target.targetMiniLeagueId,
      targetCompetitionId: target.targetCompetitionId,
      isImportant: important,
      sendPush: false,
    };

    checkSession();
    onProgress("");
    // Existing-post edits keep their normal single-save behavior.
    if (editPost) {
      const media = await uploadMedia();
      onWriteStarted();
      await withPublishDeadline(() => saveClubNewsPostEdit(editPost, {
        ...details, ...media, attachments: [...existingAttachments, ...media.attachments],
      }), NEWS_WRITE_TIMEOUT_MS, "The save took too long.");
      return { postId: editPost.id };
    }

    const hasUploads = filesToUpload.length > 0;
    const storedBody = hasUploads && Array.from(body).length + NEWS_MEDIA_PENDING_TOKEN.length <= 8000
      ? `${NEWS_MEDIA_PENDING_TOKEN}${body}`
      : body;
    let createdRevision: number | undefined;

    // Capture the routing decision so post-publish Supabase-only steps can
    // be skipped when the post went to the canister.
    let isIcpBackend = false;
    const data = await withPublishDeadline(signal => withFeatureBackend("news", {
      supabase: async () => {
        if (signal.aborted) throw new Error("The publish request expired.");
        checkSession();
        onWriteStarted();
        const { data, error } = await supabase
          .from("club_news")
          .insert({
            club_id: postClubId,
            title: headline,
            content: storedBody,
            image_url: null,
            author_id: user?.id ?? null,
            target_team_ids: target.targetTeamIds,
            target_mini_league_id: target.targetMiniLeagueId,
            target_competition_id: target.targetCompetitionId,
            is_important: important,
            attachments: [],
          })
          .select("id")

          .single();
        if (error) throw error;
        return data;
      },
      icp: async (ctx) => {
        if (signal.aborted) throw new Error("The publish request expired.");
        checkSession();
        onWriteStarted();
        isIcpBackend = true;
        // The canister news post carries the full Supabase shape —
        // header image, team targeting, importance and attachments.
        // Push notifications and the chat share below stay Supabase-only.
        const post = await createLiveNewsPost(
          ctx,
          postClubId,
          headline,
          storedBody,
          "published",
          {
            targetTeamIds: target.targetTeamIds,
            targetMiniLeagueId: target.targetMiniLeagueId,
            targetCompetitionId: target.targetCompetitionId,
            sendPush,
            isImportant: important,
            imageUrl: null,
            attachments: [],
          },
        );
        if (audience === "competition" || audience === "mini_league") {
          await setLiveNewsPostTarget(ctx, post.id, audience, targetId);
        }
        createdRevision = Number(post.revision ?? 1);
        return { id: post.id };
      },
    }, writeOnce({ clubId: postClubId })), NEWS_WRITE_TIMEOUT_MS, "The publish took too long. Please try again.");

    // The post is saved. Supabase-only notifications and chat sharing
    // run independently of the confirmation screen and of each other.
    checkSession();
    if (!isIcpBackend) {
      void (async () => {
        try {
          const { error } = await supabase.rpc("notify_club_news", { _news_id: data.id, _send_push: sendPush });
          if (error) console.warn("[ClubNews] notify failed", error.message);
        } catch (error) {
          console.warn("[ClubNews] notify failed", error);
        }
      })();
      if (audience === "club" || audience === "teams") void (async () => {
        try {
          const { error } = await supabase.functions.invoke(
            "auto-post-news-to-chat",
            { body: { newsId: data.id } },
          );
          if (error) console.warn("[ClubNews] chat post failed", error.message);
        } catch (error) {
          console.warn("[ClubNews] chat post failed", error);
        }
      })();
    }

    if (!hasUploads) return { postId: data.id };
    let post: ClubNewsRow = {
      id: data.id, club_id: postClubId, title: headline, content: storedBody, image_url: null,
      author_id: user?.id ?? null, target_team_ids: target.targetTeamIds,
      target_mini_league_id: target.targetMiniLeagueId, target_competition_id: target.targetCompetitionId,
      is_important: important, published_at: new Date().toISOString(), revision: createdRevision, attachments: [],
    };
    return {
      postId: data.id,
      completeMedia: async (setWriting: (writing: boolean) => void) => {
        await uploadMedia(async final => {
          const media = uploadedMedia();
          const nextBody = final ? body : storedBody;
          await withPublishDeadline(signal => saveClubNewsPostEdit(post, { ...details, ...media, content: nextBody }, {
            checkSession: () => {
              if (signal.aborted) throw new Error("The media update expired.");
              checkSession();
              setWriting(true);
            },
          }), NEWS_WRITE_TIMEOUT_MS, "The media update took too long.");
          post = {
            ...post, content: nextBody, image_url: media.imageUrl, attachments: media.attachments,
            revision: post.revision === undefined ? undefined : post.revision + 1,
          };
          setWriting(false);
        });
      },
    };
  };

  const publish = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: () => publishNews(setUploadProgress, () => { submissionStarted.current = true; }, () => {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["club-news"] });
      void queryClient.invalidateQueries({ queryKey: ["club-news-post"] });
      queryClient.removeQueries({ queryKey: draftKey, exact: true });
      reset();
      toast({ title: "News updated", description: "Members see the changes now." });
      onOpenChange(false);
    },
    onError: (error: unknown) => {
      if (submissionStarted.current) {
        setOutcomeUnknown(true);
        setPublishError("We couldn’t confirm the result. Check Club news before posting again.");
      } else {
        setPublishError(error instanceof Error ? error.message : "Couldn’t prepare this post. Please try again.");
      }
    },
    onSettled: () => {
      publishing.current = false;
      setUploadProgress("");
    },
  });


  const draft = (): NewsDraft => ({
    clubId: effectiveClubId, title, content, audience, teamIds, targetId, important,
    sendPush, imageFile, extraImages: extraImages.map(({ id, file }) => ({ id, file })),
    docFiles: docFiles.map(({ id, file }) => ({ id, file })), existingImageUrl, existingAttachments, outcomeUnknown,
  });
  const keepDraft = () => {
    if (recovery && user?.id) updatePendingClubNews(queryClient, user.id, recovery.id, { draft: draft(), audienceLabel });
    else {
      queryClient.setQueryDefaults(draftPrefix, { meta: { persist: false }, gcTime: Infinity });
      queryClient.setQueryData(draftKey, draft());
    }
    onOpenChange(false);
  };
  const discardDraft = () => {
    if (recovery && user?.id) dropPendingClubNews(queryClient, user.id, recovery.id);
    queryClient.removeQueries({ queryKey: draftKey, exact: true });
    reset();
    onOpenChange(false);
  };
  const requestClose = () => {
    if (publishing.current || step === "leave") return;
    if (!recovery && !editPost && !title.trim() && !content.trim() && !attachmentCount && audience === "club" && !important && !sendPush) {
      discardDraft();
    } else {
      setPreviousStep(step);
      setStep("leave");
    }
  };
  const newAttachments = [...extraImages.map(item => ({ ...item, kind: "image" as const })),
    ...docFiles.map(item => ({ ...item, kind: "file" as const }))];
  const previewAttachments: NewsAttachment[] = [
    ...existingAttachments,
    ...newAttachments.map(({ id, file, preview, kind }) => ({
      url: preview, name: file.name, size: file.size, mimeType: file.type || null, kind,
      anchor: content.includes(attachmentToken(id)) ? id : null,
    })),
  ];
  const cover = imagePreview || existingImageUrl;
  const manageAudience = () => {
    audienceBeforeEdit.current = { audience, teamIds, targetId };
    setStep("audience");
  };
  const back = () => {
    if (step === "audience" && audienceBeforeEdit.current) {
      setAudience(audienceBeforeEdit.current.audience);
      setTeamIds(audienceBeforeEdit.current.teamIds);
      setTargetId(audienceBeforeEdit.current.targetId);
    }
    if (step === "write") requestClose();
    else if (step === "add" || step === "attachments") setStep(step === "add" && attachmentCount ? "attachments" : "write");
    else setStep(step === "audience" ? "review" : step === "leave" ? previousStep : "write");
  };
  const submit = () => {
    if (publishing.current || outcomeUnknown || !title.trim() || !audienceReady) return;
    setPublishError("");
    submissionStarted.current = false;
    publishing.current = true;
    if (editPost) {
      publish.mutate();
      return;
    }

    const ownerId = user?.id;
    if (!ownerId) {
      publishing.current = false;
      setPublishError("Sign in again to publish this post.");
      return;
    }
    const id = recovery?.id ?? crypto.randomUUID();
    uploadedFiles.current = recovery?.uploads ?? uploadedFiles.current;
    const snapshot = draft();
    recordPendingClubNews(queryClient, ownerId, {
      id, draft: { ...snapshot, title: title.trim().slice(0, TITLE_MAX), content: content.trim() },
      audienceLabel, status: "publishing", message: "Publishing…", uploads: uploadedFiles.current,
    });
    queryClient.removeQueries({ queryKey: draftKey, exact: true });

    const checkSession = () => {
      if (!hasPendingClubNews(queryClient, ownerId, id)) throw new Error("The publish session ended.");
    };
    const refreshNews = () => {
      void queryClient.invalidateQueries({ queryKey: ["club-news"] });
      void queryClient.invalidateQueries({ queryKey: ["club-news-post"] });
    };
    const updatePending = (patch: Partial<PendingClubNews>) => updatePendingClubNews(queryClient, ownerId, id, patch);
    const progress = (message: string) => updatePending({ message: message || "Publishing…" });
    let writeStarted = false;
    void publishNews(progress, () => { writeStarted = true; }, checkSession).then(({ postId, completeMedia }) => {
      const finish = () => {
        updatePending({ status: "published", message: "News published", postId, uploads: undefined, retryMedia: undefined });
        refreshNews();
      };
      if (!completeMedia) {
        finish();
        return;
      }

      updatePending({ postId, message: "Article published. Preparing photos and files…" });
      refreshNews();
      let running = false;
      const upload = async () => {
        if (running || !hasPendingClubNews(queryClient, ownerId, id)) return;
        running = true;
        let updating = false;
        updatePending({ status: "publishing", retryMedia: undefined });
        try {
          await completeMedia(writing => {
            updating = writing;
            if (!writing) refreshNews();
          });
          finish();
        } catch (error) {
          updatePending({
            status: updating ? "unconfirmed" : "failed",
            message: updating
              ? "The article is published. Check the article for its attachment update."
              : `The article is published. ${error instanceof Error ? error.message : "An attachment couldn’t be uploaded."}`,
            retryMedia: updating ? undefined : () => { void upload(); },
          });
          refreshNews();
        } finally {
          running = false;
        }
      };
      void upload();
    }, (error: unknown) => {
      updatePending({
        status: writeStarted ? "unconfirmed" : "failed",
        message: writeStarted
          ? "We couldn’t confirm the result. Check Club News before posting again."
          : error instanceof Error ? error.message : "Couldn’t publish this post. Please try again.",
      });
    }).finally(() => { publishing.current = false; });

    onOpenChange(false);
    navigate(pendingClubNewsPath(id));
  };
  const finishPicking = (input: HTMLInputElement, kind: "cover" | "image" | "file") => {
    const selected = Array.from(input.files ?? []);
    input.value = "";
    const scope = seededRef.current;
    if (!selected.length) return;
    void materializePickedFiles(selected).then(files => {
      if (scope !== seededRef.current) return;
      if (kind === "cover") pickImage(files[0] ?? null);
      else if (kind === "image") addExtraImages(files);
      else addDocFiles(files);
      setStep("attachments");
    }).catch(error => toast({
      title: "Couldn’t add attachment",
      description: error instanceof Error ? error.message : "Pick the file again.",
      variant: "destructive",
    }));
  };

  const actionClass = "min-h-11 w-full text-base sm:w-auto";
  const photosFull = existingImages.length + extraImages.length >= NEWS_MAX_IMAGES;
  const filesFull = existingFiles.length + docFiles.length >= NEWS_MAX_FILES;
  const mediaChoices = [
    { label: "Cover photo", detail: "Top of the post", icon: ImagePlus, input: fileInputRef },
    { label: "Photos", detail: "Below the article", icon: ImagePlus, input: extraImagesInputRef, full: photosFull },
    { label: "Files", detail: "PDFs and documents", icon: Paperclip, input: docsInputRef, full: filesFull },
  ];

  return (
    <ResponsiveDialog keyboardSafe open={open} onOpenChange={next => { if (!next) requestClose(); }}>
      <ResponsiveDialogContent fullScreen scrollWithoutDragging className="flex h-[min(49rem,calc(100dvh-3rem))] max-w-xl flex-col gap-0 overflow-hidden p-0 sm:p-0">
        <div className="flex min-h-0 flex-1 flex-col">
          <header className="flex shrink-0 items-center gap-2 border-b px-3 pb-2 pt-[max(.5rem,env(safe-area-inset-top,0px))]">
            <Button type="button" variant="ghost" size="icon" className="shrink-0"
              aria-label={step === "write" ? "Close composer" : "Back"}
              disabled={publish.isPending} onClick={back}>
              <ArrowLeft className="size-5" aria-hidden="true" />
            </Button>
            <ResponsiveDialogTitle className="text-xl">
              {step === "write" && editPost ? "Edit club news" : stepTitles[step]}
            </ResponsiveDialogTitle>
            <ResponsiveDialogDescription className="sr-only">Write and review a club news post.</ResponsiveDialogDescription>
            {step === "review" && <Button type="button" variant="ghost" className="ml-auto" disabled={publish.isPending} onClick={() => setStep("write")}>Edit</Button>}
          </header>

          <div ref={bodyRef} className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6" data-vaul-no-drag data-news-scroll>
            {step === "write" && <>
              {clubs.length > 1 && !editPost ? (
                <MobileCardSelect label="Club" value={effectiveClubId} onValueChange={next => {
                  setClubId(next);
                  setAudience("club");
                  setTeamIds([]);
                  setTargetId("");
                }} options={clubs.map(item => ({ value: item.id, label: item.name }))} placeholder="Select club" />
              ) : clubLabel && <p className="w-fit rounded-full bg-primary/10 px-3 py-1.5 text-sm font-medium">{clubLabel}</p>}
              <div className="space-y-2">
                <Label htmlFor="news-title">Title</Label>
                <Input id="news-title" className="min-h-11 text-base" maxLength={TITLE_MAX}
                  value={title} onChange={event => setTitle(event.target.value)} placeholder="Give your post a title" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="news-content">Article</Label>
                <Textarea id="news-content" className="min-h-36 text-base" rows={5} ref={contentRef}
                  placeholder="What do members need to know?" value={content} onChange={event => {
                    setContent(event.target.value);
                    caretRef.current = event.target.selectionStart;
                  }}
                  onSelect={rememberCaret} onBlur={rememberCaret} />
              </div>
              {(mediaAvailable || attachmentCount > 0) && <Button type="button" variant="outline" className={actionClass}
                onClick={() => setStep(attachmentCount ? "attachments" : "add")}>
                <Paperclip aria-hidden="true" /> {attachmentCount ? `Attachments (${attachmentCount})` : "Add photo or file"}
              </Button>}
            </>}

            {step === "add" && <div className="space-y-3">
              {mediaChoices.map(({ label, detail, icon: Icon, input, full }) => (
                <button key={label} type="button" disabled={!mediaAvailable || full} onClick={() => input.current?.click()}
                  className="flex min-h-16 w-full items-center gap-3 rounded-xl border p-3 text-left disabled:opacity-50">
                  <Icon className="size-5 shrink-0 text-primary" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{label}</span>
                    <span className="block text-sm text-muted-foreground">{full ? "Limit reached" : detail}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
                </button>
              ))}
            </div>}

            {step === "attachments" && <>
              {cover && <section aria-label="Cover photo" className="flex items-center gap-3 rounded-xl border p-3">
                <SecureImage src={cover} alt="Cover preview" className="size-16 shrink-0 rounded-lg object-cover" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">Cover photo</p>
                  {mediaAvailable && <Button type="button" variant="link" className="px-0" onClick={() => fileInputRef.current?.click()}>Replace cover photo</Button>}
                </div>
                <Button type="button" variant="ghost" size="icon" aria-label="Remove cover photo" onClick={() => {
                  pickImage(null);
                  setExistingImageUrl(null);
                }}><X aria-hidden="true" /></Button>
              </section>}
              {(["image", "file"] as const).map(kind => {
                const saved = existingAttachments.filter(item => item.kind === kind);
                const picked = newAttachments.filter(item => item.kind === kind);
                if (!saved.length && !picked.length) return null;
                return <section className="space-y-2" key={kind}>
                  <h3 className="font-semibold">{kind === "image" ? "Photos" : "Files"}</h3>
                  {saved.map((item, index) => attachmentRow({
                    key: `saved-${item.url}-${index}`, name: item.name, kind,
                    url: item.url, size: item.size,
                    showPlacement,
                    placed: !!item.anchor && content.includes(attachmentToken(item.anchor)),
                    remove: () => dropExistingAttachment(item),
                    place: () => placeExistingAttachment(item), unplace: () => unplaceExistingAttachment(item),
                  }))}
                  {picked.map(item => attachmentRow({
                    key: item.id, name: item.file.name, kind, url: item.preview, size: item.file.size,
                    showPlacement,
                    placed: content.includes(attachmentToken(item.id)),
                    remove: () => {
                      removeToken(item.id);
                      if (kind === "image") setExtraImages(prev => prev.filter(file => file.id !== item.id));
                      else setDocFiles(prev => prev.filter(file => file.id !== item.id));
                    },
                    place: () => insertAtCaret(item.id, item.file.name), unplace: () => removeToken(item.id),
                  }))}
                </section>;
              })}
              {mediaAvailable && <div className="grid gap-2">
                {!cover && <Button type="button" variant="outline" className={actionClass} onClick={() => fileInputRef.current?.click()}>
                  <ImagePlus aria-hidden="true" /> Add cover photo
                </Button>}
                <Button type="button" variant="outline" className={actionClass} disabled={photosFull}
                  onClick={() => extraImagesInputRef.current?.click()}>
                  <ImagePlus aria-hidden="true" /> {photosFull ? "Photo limit reached" : "Add photos"}
                </Button>
                <Button type="button" variant="outline" className={actionClass} disabled={filesFull}
                  onClick={() => docsInputRef.current?.click()}>
                  <Paperclip aria-hidden="true" /> {filesFull ? "File limit reached" : "Add files"}
                </Button>
              </div>}
              {previewAttachments.length > 0 && <Button type="button" variant="link" className="px-0" aria-expanded={showPlacement}
                onClick={() => setShowPlacement(current => !current)}>{showPlacement ? "Hide placement options" : "Placement options"}</Button>}
            </>}

            {step === "audience" && <>
              {clubLabel && <p className="text-sm font-medium text-muted-foreground">{clubLabel}</p>}
              <div className="space-y-2">
                {audienceOptions.map(option => <button key={option.key} type="button" aria-pressed={audience === option.key}
                  className={`flex min-h-11 w-full items-center justify-between rounded-lg border px-3 text-left text-base ${audience === option.key ? "border-primary bg-primary/10 font-semibold" : ""}`}
                  onClick={() => { setAudience(option.key); setTargetId(""); }}>
                  {option.label === "Entire club" ? "Whole club" : option.label}
                  {audience === option.key && <Check className="size-4 text-primary" aria-hidden="true" />}
                </button>)}
              </div>
              {audience === "teams" && <div className="rounded-lg border px-3">
                {teams.length === 0 && <p className="py-3 text-sm text-muted-foreground">No teams are available in this club.</p>}
                {teams.map(team => <label key={team.id} className="flex min-h-11 items-center gap-3 border-b last:border-0">
                  <Checkbox checked={teamIds.includes(team.id)} onCheckedChange={checked => setTeamIds(prev => checked
                    ? [...prev, team.id] : prev.filter(id => id !== team.id))} />
                  {team.name}
                </label>)}
              </div>}
              {(audience === "competition" || audience === "mini_league") && <MobileCardSelect
                label={audience === "competition" ? "Competition" : "Mini league"} value={targetId} onValueChange={setTargetId}
                options={(audience === "competition" ? competitions : miniLeagues).map(item => ({ value: item.id, label: item.name }))}
                placeholder={audience === "competition" ? "Select competition" : "Select mini league"} />}
            </>}

            {step === "review" && <>
              <button type="button" disabled={publish.isPending} onClick={manageAudience}
                className="flex min-h-12 w-full items-center gap-3 rounded-lg bg-primary/10 px-3 text-left">
                <span className="shrink-0 font-semibold">Audience</span>
                <span className="min-w-0 flex-1 break-words py-2 text-sm">{audienceLabel}</span>
                <span className="font-medium text-primary">Change</span>
              </button>
              {!editPost && <label className="flex min-h-14 items-center justify-between gap-3 rounded-lg border p-3">
                <span><span className="block font-medium">Send push notification</span>
                  <span className="block text-sm text-muted-foreground">{sendPush ? `Notify ${audienceLabel.toLowerCase() === "whole club" ? "the whole club" : audienceLabel}.` : "Members can still see the post."}</span></span>
                <Switch checked={sendPush} disabled={publish.isPending} onCheckedChange={setSendPush} aria-label="Send push notification" />
              </label>}
              <label className="flex min-h-11 items-center justify-between gap-3 rounded-lg border px-3">
                <span>Mark as important</span>
                <Switch checked={important} disabled={publish.isPending} onCheckedChange={setImportant} aria-label="Mark as important" />
              </label>
              <article aria-label="Post preview" className="space-y-3 overflow-hidden rounded-xl border p-3">
                {cover && <NewsImageButton url={cover} alt="Post cover" className="aspect-video w-full rounded-lg object-cover" />}
                <h3 className="break-words text-xl font-semibold">{title.trim()}</h3>
                <NewsArticleBody content={content} attachments={previewAttachments} />
              </article>
            </>}

            {step === "leave" && <p className="text-sm text-muted-foreground">Keep your text and attachments while this app session stays open, or discard the draft.</p>}

          </div>

          <footer className="grid shrink-0 gap-2 border-t bg-background px-4 pt-3 pb-[max(.75rem,env(safe-area-inset-bottom,0px))] sm:flex sm:justify-end" data-news-footer>
            {step === "write" && <Button type="button" className={actionClass} disabled={!title.trim()} onClick={() => {
              setStep("review");
            }}>Review</Button>}
            {(step === "attachments" || step === "add") && <Button type="button" className={actionClass}
              onClick={() => setStep(step === "add" && attachmentCount ? "attachments" : "write")}>Done</Button>}
            {step === "audience" && <Button type="button" className={actionClass} disabled={!audienceReady} onClick={() => setStep("review")}>Apply audience</Button>}
            {step === "review" && publishError && <div className="min-w-0 self-center rounded-lg bg-destructive/10 p-3 sm:mr-auto">
              <p role="alert" className="break-words text-sm text-destructive">{publishError}</p>
              {attachmentCount > 0 && !outcomeUnknown && <Button type="button" variant="link" className="px-0" onClick={() => setStep("attachments")}>Edit attachments</Button>}
            </div>}
            {step === "review" && outcomeUnknown && !publishError && (
              <p role="status" className="self-center text-sm sm:mr-auto">Check Club news for the result of the previous attempt.</p>
            )}
            {step === "review" && (outcomeUnknown ? (
              <Button type="button" className={actionClass} onClick={() => { keepDraft(); navigate("/news"); }}>Check Club news</Button>
            ) : (
              <Button type="button" className={actionClass} disabled={publish.isPending || !title.trim()}
                onClick={audienceReady ? submit : manageAudience}>
                {publish.isPending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                {!audienceReady ? "Choose audience" : publish.isPending ? (uploadProgress || (editPost ? "Saving…" : "Publishing…")) : editPost ? "Save changes" : "Publish"}
              </Button>
            ))}
            {step === "leave" && <>
              <Button type="button" variant="outline" onClick={discardDraft}>Discard draft</Button>
              <Button type="button" className={actionClass} onClick={keepDraft}>Keep draft</Button>
            </>}
          </footer>
          <input ref={fileInputRef} type="file" accept="image/*" hidden onChange={event => finishPicking(event.currentTarget, "cover")} />
          <input ref={extraImagesInputRef} type="file" accept="image/*" multiple hidden onChange={event => finishPicking(event.currentTarget, "image")} />
          <input ref={docsInputRef} type="file" multiple hidden onChange={event => finishPicking(event.currentTarget, "file")} />
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

function attachmentRow(item: {
  key: string; name: string; kind: "image" | "file"; url: string; size?: number | null;
  showPlacement: boolean; placed: boolean; remove: () => void; place: () => void; unplace: () => void;
}) {
  return (
    <div key={item.key} className="flex items-center gap-3 rounded-lg border p-2">
      {item.kind === "image"
        ? <SecureImage src={item.url} alt="" className="size-14 shrink-0 rounded object-cover" />
        : <FileText className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-medium">{item.name}</p>
        {formatFileSize(item.size) && <p className="text-xs text-muted-foreground">{formatFileSize(item.size)}</p>}
        {item.showPlacement && <Button type="button" variant="link" className="min-h-9 px-0 text-xs" onClick={item.placed ? item.unplace : item.place}>
          {item.placed ? "Move below article" : "Place in article"}
        </Button>}
      </div>
      <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label={`Remove ${item.name}`} onClick={item.remove}><X aria-hidden="true" /></Button>
    </div>
  );
}
