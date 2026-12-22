import { Suspense, useState } from "react";
import { Images, MessageCircle } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import type { VaultFolderView } from "@/features/vault/types";
import { lazyWithRetry } from "@/lib/lazyWithRetry";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";

const ChatMediaViewer = lazyWithRetry(() => import("@/components/chat/ChatMediaViewer")
  .then(({ ChatMediaViewer }) => ({ default: ChatMediaViewer })));

// Open originals through the existing membership-checked readers. They are
// deliberately outside Vault file selection, sharing, export and deletion.
export function VaultSourcePhotos({ view }: { view: VaultFolderView }) {
  const [chatOpen, setChatOpen] = useState(false);
  if ((view.type !== "club" && view.type !== "team") || view.folderId || !isFeatureRoutedToIcp("vault")) return null;
  const gallery = isFeatureRoutedToIcp("media");
  const chat = isFeatureRoutedToIcp("messaging");
  if (!gallery && !chat) return null;
  const teamId = view.type === "team" ? view.teamId : undefined;
  const params = new URLSearchParams({ club: view.clubId });
  if (teamId) params.set("team", teamId);
  return (
    <section aria-label="Shared photos" className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {gallery && (
          <Button variant="outline" size="sm" asChild>
            <Link to={`/media?${params}`}><Images className="mr-2 h-4 w-4" />Gallery photos</Link>
          </Button>
        )}
        {chat && (
          <Button variant="outline" size="sm" onClick={() => setChatOpen(true)}>
            <MessageCircle className="mr-2 h-4 w-4" />{teamId ? "Team" : "Club"} chat photos
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">These links open the originals. Removing an original also removes access here.</p>
      {chat && chatOpen && (
        <Suspense fallback={<p role="status">Loading chat photos…</p>}>
          <ChatMediaViewer open onOpenChange={setChatOpen} chatType={view.type} chatId={teamId ?? view.clubId}
            clubId={view.clubId} teamId={teamId} />
        </Suspense>
      )}
    </section>
  );
}
