import { useNavigate } from "react-router-dom";
import NewsAudienceTags from "@/components/news/NewsAudienceTags";
import { getNewsAudienceTags, getPendingNewsAudienceTags } from "@/features/news/newsAudienceTags";
import { useNewsAudienceNames } from "@/features/news/useNewsAudienceNames";
import { SecureImage } from "@/components/SecureImage";
import { format, parseISO } from "date-fns";
import { ChevronRight, Newspaper } from "lucide-react";
import { useClubTheme } from "@/hooks/useClubTheme";
import { useAuth } from "@/hooks/useAuth";
import { pendingClubNewsPath, usePendingClubNews } from "@/features/news/pendingClubNews";
import { useClubNewsFeed, useNewsPublishableClubs } from "@/features/news/useClubNews";
import { newsMediaUploading, stripAttachmentTokens } from "@/features/news/newsAttachments";

const HOME_NEWS_LIMIT = 1;

/**
 * Home "Club News" — a compact card for the latest post. Hidden
 * for members when nothing is published; the full archive lives at /news.
 */
export default function ClubNewsSection() {
  const navigate = useNavigate();
  const { activeClubFilter } = useClubTheme();
  const { data: posts = [] } = useClubNewsFeed(activeClubFilter, HOME_NEWS_LIMIT);
  const { data: publishableClubs = [] } = useNewsPublishableClubs();
  const canPublish = publishableClubs.length > 0;

  const { user } = useAuth();
  const pendingPosts = usePendingClubNews(user?.id);
  const latest = posts[0];
  const { teams, competitions } = useNewsAudienceNames(posts);
  const pending = pendingPosts.find(post => (!activeClubFilter || post.draft.clubId === activeClubFilter)
    && (post.status === "publishing" || (post.status !== "published" && post.postId === latest?.id && !!post.postId)));
  if (!latest && !pending && !canPublish) return null;

  if (!latest && !pending) {
    return (
      <section>
        <button
          type="button"
          onClick={() => navigate("/news")}
          className="flex w-full items-center gap-3 rounded-xl border border-dashed border-border px-3.5 py-2.5 text-left transition-colors hover:border-primary/50"
        >
          <Newspaper className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-foreground">Post your first club news</span>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      </section>
    );
  }

  const title = pending?.draft.title ?? latest?.title;
  const audienceTags = pending ? getPendingNewsAudienceTags(pending) : latest ? getNewsAudienceTags(latest, teams, competitions) : [];
  const preview = stripAttachmentTokens(pending?.draft.content ?? latest?.content ?? "").replace(/\s+/g, " ").trim();
  const status = pending?.message || (latest && newsMediaUploading(latest.content, latest.published_at) ? "Attachments uploading…" : null);
  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-[17px] font-semibold tracking-tight text-foreground">Club News</h2>
        <button
          type="button"
          onClick={() => navigate("/news")}
          className="flex items-center gap-0.5 text-[13px] font-medium text-muted-foreground hover:text-foreground"
        >
          View all <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
      <button
        type="button"
        onClick={() => navigate(pending ? pendingClubNewsPath(pending.id) : `/news/${latest?.id}`)}
        className="flex w-full items-center gap-3 rounded-2xl border border-border/60 bg-card p-3 text-left transition-colors hover:border-border"
      >
        {!pending && latest?.image_url && (
          <SecureImage
            src={latest.image_url}
            alt=""
            className="h-[60px] w-[88px] shrink-0 rounded-lg object-cover"
          />
        )}
        <div className="min-w-0 flex-1">
          <p className="line-clamp-1 text-[15px] font-semibold leading-snug text-foreground">{title}</p>
          {preview && (
            <p className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-muted-foreground">{preview}</p>
          )}
          {audienceTags.length > 0 && <div className="mt-1"><NewsAudienceTags tags={audienceTags} /></div>}
          <p className="mt-1 text-[11px] font-medium text-muted-foreground">
            {status ?? (latest ? format(parseISO(latest.published_at), "d MMM yyyy") : null)}
            {(pending?.draft.important ?? latest?.is_important) && <span className="ml-2 text-destructive">Important</span>}
          </p>
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
    </section>
  );
}
