import { useNavigate } from "react-router-dom";
import { SecureImage } from "@/components/SecureImage";
import { format, parseISO } from "date-fns";
import { ChevronRight } from "lucide-react";
import { useClubTheme } from "@/hooks/useClubTheme";
import { useClubNewsFeed, useNewsPublishableClubs } from "@/features/news/useClubNews";
import { stripAttachmentTokens } from "@/features/news/newsAttachments";

const HOME_NEWS_LIMIT = 3;

/**
 * Home "Club News" — a lightweight editorial feed of the latest posts. Hidden
 * for members when nothing is published; the full archive lives at /news.
 */
export default function ClubNewsSection() {
  const navigate = useNavigate();
  const { activeClubFilter } = useClubTheme();
  const { data: posts = [] } = useClubNewsFeed(activeClubFilter, HOME_NEWS_LIMIT);
  const { data: publishableClubs = [] } = useNewsPublishableClubs();
  const canPublish = publishableClubs.length > 0;

  if (posts.length === 0 && !canPublish) return null;

  return (
    <section className="space-y-1">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-[17px] font-semibold tracking-tight text-foreground">Club News</h2>
        {posts.length > 0 && (
          <button
            type="button"
            onClick={() => navigate("/news")}
            className="flex items-center gap-0.5 text-[13px] font-medium text-muted-foreground hover:text-foreground"
          >
            See all <ChevronRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {posts.length === 0 ? (
        <button
          type="button"
          onClick={() => navigate("/news")}
          className="flex w-full items-center gap-3 px-1 py-3 text-left"
        >
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-medium text-foreground">Post your first club news</p>
            <p className="mt-0.5 text-[12px] text-muted-foreground">
              Only club admins see this. Members see nothing until you publish.
            </p>
          </div>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
      ) : (
        <ul className="divide-y divide-border/50">
          {posts.slice(0, HOME_NEWS_LIMIT).map((post) => {
            const preview = stripAttachmentTokens(post.content).replace(/\s+/g, " ").trim();
            return (
              <li key={post.id}>
                <button
                  type="button"
                  onClick={() => navigate(`/news/${post.id}`)}
                  className="flex w-full items-start gap-3 px-1 py-3 text-left transition-opacity hover:opacity-80"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      {format(parseISO(post.published_at), "d MMM yyyy")}
                      {post.is_important && <span className="ml-2 text-destructive">Important</span>}
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-[15px] font-semibold leading-snug text-foreground">
                      {post.title}
                    </p>
                    {preview && (
                      <p className="mt-0.5 line-clamp-1 text-[13px] text-muted-foreground">{preview}</p>
                    )}
                  </div>
                  {post.image_url && (
                    <SecureImage
                      src={post.image_url}
                      alt=""
                      className="h-16 w-16 shrink-0 rounded-xl object-cover"
                    />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
