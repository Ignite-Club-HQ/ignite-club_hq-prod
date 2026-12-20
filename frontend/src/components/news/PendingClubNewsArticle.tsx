import { useEffect, useState } from "react";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NewsImageButton } from "./NewsAttachments";
import NewsArticleBody from "./NewsArticleBody";
import NewsAudienceTags from "./NewsAudienceTags";
import { getPendingNewsAudienceTags } from "@/features/news/newsAudienceTags";
import { attachmentToken } from "@/features/news/newsAttachments";
import type { PendingClubNews } from "@/features/news/pendingClubNews";

export default function PendingClubNewsArticle({
  post, onBack, onEdit, onViewPublished,
}: {
  post: PendingClubNews;
  onBack: () => void;
  onEdit: () => void;
  onViewPublished: (newsId: string) => void;
}) {
  const { draft } = post;
  const [localUrls, setLocalUrls] = useState<Map<File, string>>(() => new Map());

  useEffect(() => {
    const urls = new Map<File, string>();
    for (const file of [draft.imageFile, ...draft.extraImages.map(item => item.file), ...draft.docFiles.map(item => item.file)]) {
      if (file && !urls.has(file)) urls.set(file, URL.createObjectURL(file));
    }
    setLocalUrls(urls);
    return () => { urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [draft]);

  const cover = draft.imageFile ? localUrls.get(draft.imageFile) : draft.existingImageUrl;
  const localAttachments = [
    ...draft.extraImages.map(item => ({ ...item, kind: "image" as const })),
    ...draft.docFiles.map(item => ({ ...item, kind: "file" as const })),
  ].flatMap(({ file, id, kind }) => {
    const url = localUrls.get(file);
    return url ? [{
      url, kind, name: file.name, size: file.size, mimeType: file.type,
      anchor: draft.content.includes(attachmentToken(id)) ? id : null,
    }] : [];
  });

  return (
    <div className="container mx-auto max-w-2xl space-y-4 px-4 py-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon" onClick={onBack} aria-label="Back to Club News">
          <ArrowLeft className="size-5" aria-hidden="true" />
        </Button>
        <h1 className="text-lg font-bold">Club News</h1>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 p-3">
        <div className="flex min-w-0 items-start gap-2">
          {post.status === "publishing" && <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden="true" />}
          <div>
            <p role={post.status === "failed" || post.status === "unconfirmed" ? "alert" : "status"} className="break-words text-sm font-medium">
              {post.message}
            </p>
            {post.status === "publishing" && <p className="text-xs text-muted-foreground">{post.postId ? "Members can read the article now. You can keep using the app while the attachments upload." : "This preview is private until the article is saved."}</p>}
          </div>
        </div>
        {post.status === "failed" && !post.postId && <Button size="sm" variant="outline" onClick={onEdit}>Edit draft</Button>}
        {post.retryMedia && <Button size="sm" variant="outline" onClick={post.retryMedia}>Retry uploads</Button>}
        {post.status === "unconfirmed" && !post.postId && <Button size="sm" variant="outline" onClick={onBack}>Check Club News</Button>}
        {post.postId && <Button size="sm" onClick={() => onViewPublished(post.postId!)}>View published post</Button>}
      </div>
      <article className="space-y-3" aria-label="Club News article">
        {cover && <NewsImageButton url={cover} alt="Post cover" className="max-h-64 w-full rounded-lg object-cover" />}
        <div className="space-y-1.5">
          <h2 className="text-xl font-bold leading-tight">{draft.title}</h2>
          {draft.audience === "club"
            ? <p className="text-xs text-muted-foreground">Audience: {post.audienceLabel}</p>
            : <NewsAudienceTags tags={getPendingNewsAudienceTags(post)} />}
        </div>
        <NewsArticleBody content={draft.content} attachments={[...draft.existingAttachments, ...localAttachments]} />
      </article>
    </div>
  );
}
