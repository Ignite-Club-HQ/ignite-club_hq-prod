import { useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { ArrowLeft, Loader2, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog";
import { supabase } from "@/integrations/supabase/client";
import {
  deleteClubNewsPost,
  useCanManageNewsPost,
  useClubNewsPost,
} from "@/features/news/useClubNews";
import { NEWS_MEDIA_PENDING_TOKEN, newsMediaUploading, parseNewsAttachments } from "@/features/news/newsAttachments";
import ClubNewsComposer from "@/components/news/ClubNewsComposer";
import NewsArticleBody from "@/components/news/NewsArticleBody";
import NewsAudienceTags from "@/components/news/NewsAudienceTags";
import { getNewsAudienceTags } from "@/features/news/newsAudienceTags";
import { useNewsAudienceNames } from "@/features/news/useNewsAudienceNames";
import { NewsImageButton } from "@/components/news/NewsAttachments";
import { resolveLocalAuthMode } from "@/lab/localRuntimeMode";
import { withFeatureBackend } from "@/live/featureRouter";
import { listLiveProfilesByIds } from "@/live/features/identityAccessClient";
import { toast } from "@/hooks/use-toast";

/** Full Club News article. */
export default function ClubNewsPostPage() {
  const { newsId } = useParams<{ newsId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isLocalLab = resolveLocalAuthMode(window.location.search, true);
  const { data: post, isLoading, isError, refetch } = useClubNewsPost(newsId);
  const canManage = useCanManageNewsPost(post);
  const uploading = !!post && newsMediaUploading(post.content, post.published_at);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const { teams, competitions } = useNewsAudienceNames(post ? [post] : []);
  const audienceTags = post ? getNewsAudienceTags(post, teams, competitions) : [];

  const { data: author } = useQuery({
    queryKey: ["club-news-author", post?.author_id],
    queryFn: async () => {
      const authorId = post?.author_id;
      if (!authorId) return null;
      if (isLocalLab) return "Local ICP Member";
      return withFeatureBackend("membership", {
        supabase: async () => {
          const { data } = await supabase
            .from("profiles")
            .select("display_name")
            .eq("id", authorId)
            .maybeSingle();
          return data?.display_name ?? null;
        },
        icp: async (ctx) => {
          const profiles = await listLiveProfilesByIds(ctx, [authorId]);
          return profiles[0]?.display_name ?? null;
        },
      }, { shared: 'person' });
    },
    enabled: !!post?.author_id,
  });

  const remove = useMutation({
    mutationFn: async () => {
      if (!post) throw new Error("This post is no longer available.");
      await deleteClubNewsPost(post);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["club-news"] });
      queryClient.invalidateQueries({ queryKey: ["club-news-post"] });
      toast({ title: "News deleted", description: "The post is gone for everyone." });
      setDeleteOpen(false);
      navigate(-1);
    },
    onError: (e: unknown) => {
      toast({
        title: "Couldn't delete",
        description: e instanceof Error ? e.message : "Please try again.",
        variant: "destructive",
      });
    },
  });

  return (
    <div className="container mx-auto max-w-2xl space-y-4 px-4 py-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon" onClick={() => navigate(-1)} aria-label="Back">
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <h1 className="flex-1 text-lg font-bold">Club News</h1>
        {canManage && post && (
          <>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setEditOpen(true)}
              aria-label="Edit post"
            >
              <Pencil className="h-5 w-5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setDeleteOpen(true)}
              aria-label="Delete post"
            >
              <Trash2 className="h-5 w-5" />
            </Button>
          </>
        )}
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-6 w-3/4" />
          <Skeleton className="h-40 w-full rounded-lg" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : isError && !post ? (
        <Card className="space-y-3 p-8 text-center text-sm text-muted-foreground">
          <p>Couldn’t load this post. Please try again.</p>
          <Button variant="outline" onClick={() => void refetch()}>Try again</Button>
        </Card>
      ) : !post ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          This post is no longer available.
        </Card>
      ) : (
        <article className="space-y-3">
          {post.image_url && (
            <NewsImageButton
              url={post.image_url}
              alt="Post cover"
              className="max-h-64 w-full rounded-lg object-cover"
            />
          )}
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              {post.is_important && (
                <Badge variant="destructive" className="h-5 px-2 text-[10px]">
                  Important
                </Badge>
              )}
              <span className="text-xs text-muted-foreground">
                {format(parseISO(post.published_at), "d MMM yyyy, h:mm a")}
              </span>
            </div>
            <h2 className="text-xl font-bold leading-tight">{post.title}</h2>
            {author && <p className="text-xs text-muted-foreground">By {author}</p>}
            {audienceTags.length > 0 ? <NewsAudienceTags tags={audienceTags} />
              : <p className="text-xs text-muted-foreground">Sent to the whole club</p>}
          </div>
          {post.content.includes(NEWS_MEDIA_PENDING_TOKEN) && (
            <p role="status" className="rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
              {uploading ? "Photos and files are still uploading." : "Some attachments may still be unavailable."}
            </p>
          )}
          <NewsArticleBody
            content={post.content || ""}
            attachments={parseNewsAttachments(post.attachments)}
          />

        </article>

      )}

      {post && (
        <ClubNewsComposer
          open={editOpen}
          onOpenChange={setEditOpen}
          defaultClubId={post.club_id}
          editPost={post}
        />
      )}

      <ResponsiveDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <ResponsiveDialogContent className="sm:max-w-md">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Delete this post?</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              It disappears for every member, along with its photos and files. This can't be undone.
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setDeleteOpen(false)} disabled={remove.isPending}>
              Keep post
            </Button>
            <Button
              variant="destructive"
              onClick={() => remove.mutate()}
              disabled={remove.isPending}
            >
              {remove.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Delete post
            </Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </div>
  );
}
