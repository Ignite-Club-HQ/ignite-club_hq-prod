import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Newspaper, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog";
import { useClubNewsFeed } from "@/features/news/useClubNews";
import { useAuth } from "@/hooks/useAuth";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";
import { newsPostKey } from "@/features/news/newsQueryKeys";

interface NewsPickerSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectNews: (newsId: string) => void;
  /** Active club — news is always club-scoped. */
  clubId?: string | null;
}

/**
 * Pick a published Club News post to attach to a chat message.
 * The list comes straight from club_news (RLS-scoped), so only posts the
 * sender is allowed to read can be shared.
 */
export function NewsPickerSheet({ open, onOpenChange, onSelectNews, clubId }: NewsPickerSheetProps) {
  const [search, setSearch] = useState("");
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isIcp = isFeatureRoutedToIcp("news");
  const { data: posts, isLoading } = useClubNewsFeed(clubId ?? undefined, 50);

  const filtered = useMemo(() => {
    const list = posts || [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        (p.content || "").toLowerCase().includes(q),
    );
  }, [posts, search]);

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} keyboardSafe>
      <ResponsiveDialogContent fullScreen scrollWithoutDragging className="flex max-h-[85dvh] max-w-md flex-col gap-0 overflow-hidden p-0 sm:p-0 [&>button]:hidden">
        <header className="flex shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-[max(.75rem,env(safe-area-inset-top,0px))]">
          <ResponsiveDialogTitle className="text-lg">Share club news</ResponsiveDialogTitle>
          <ResponsiveDialogDescription className="sr-only">Choose a published post to attach to your message.</ResponsiveDialogDescription>
          <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0" aria-label="Close news picker" onClick={() => onOpenChange(false)}>
            <X className="size-5" aria-hidden="true" />
          </Button>
        </header>

        <div className="shrink-0 px-4 pb-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search news"
              placeholder="Search news"
              className="min-h-11 pl-9 text-base"
            />
          </div>
        </div>

        <div role="region" aria-label="News results" className="min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain px-2 pb-[max(1rem,env(safe-area-inset-bottom,0px))]" data-vaul-no-drag>
          {isLoading ? (
            <>
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-16 w-full rounded-lg" />
            </>
          ) : filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              {posts && posts.length > 0 ? "No matching news posts." : "No club news posts yet."}
            </p>
          ) : (
            filtered.map((post) => (
              <button
                key={post.id}
                type="button"
                onClick={() => {
                  // Seed the post cache so the composer preview, the sent card
                  // and the /news/:id page open instantly on this device.
                  const feed = queryClient.getQueryState(["club-news", clubId ?? "all", 50, user?.id, isIcp]);
                  if (feed?.status === "success" && !feed.isInvalidated) {
                    queryClient.setQueryData(newsPostKey(post.id, user?.id, isIcp), post, { updatedAt: feed.dataUpdatedAt });
                  }
                  onSelectNews(post.id);
                  onOpenChange(false);
                }}
                className="flex min-h-14 w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-muted/60 active:bg-muted"
              >
                <div className="flex items-center justify-center rounded-lg bg-primary/15 p-2 shrink-0">
                  <Newspaper className="h-4 w-4 text-primary" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-foreground">{post.title}</span>
                    {post.is_important && (
                      <span className="shrink-0 rounded-full bg-destructive/15 px-1.5 text-[10px] font-semibold text-destructive">
                        Important
                      </span>
                    )}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {post.published_at ? format(parseISO(post.published_at), "d MMM yyyy") : ""}
                    {post.target_team_ids && post.target_team_ids.length > 0
                      ? ` · ${post.target_team_ids.length} team${post.target_team_ids.length === 1 ? "" : "s"}`
                      : " · Whole club"}
                  </p>
                </div>
              </button>
            ))
          )}
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
