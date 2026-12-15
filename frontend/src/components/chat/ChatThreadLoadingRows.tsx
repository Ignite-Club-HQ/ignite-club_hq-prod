import { useEffect, useState, useSyncExternalStore } from "react";
import { Flame } from "lucide-react";
import { isDecryptingChatMessages, subscribeChatMessageLoading } from "@/lib/chatMessageLoading";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export interface ChatMessageLoadingScope {
  accountId?: string;
  conversationId?: string;
}

export function ChatMessageLoadingStatus({ accountId, conversationId }: ChatMessageLoadingScope) {
  const decrypting = useSyncExternalStore(
    subscribeChatMessageLoading,
    () => isDecryptingChatMessages(accountId, conversationId),
    () => false,
  );
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 160);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div role="status" className="flex h-9 items-center gap-2.5">
      {visible && (
        <>
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground" aria-hidden="true">
            <Flame className="size-4" />
          </span>
          <span className="text-sm font-medium text-foreground">
            {decrypting ? "Decrypting messages…" : "Loading messages…"}
          </span>
        </>
      )}
    </div>
  );
}

export function ChatThreadLoadingRows({ onRetryNames, ...scope }: ChatMessageLoadingScope & { onRetryNames?: () => void } = {}) {
  if (onRetryNames) {
    return (
      <div className="mt-auto space-y-2 p-4 text-center">
        <p role="status" className="text-sm text-muted-foreground">Sender names are taking longer than expected.</p>
        <Button variant="outline" size="sm" onClick={onRetryNames}>Try again</Button>
      </div>
    );
  }
  return (
    <div className="space-y-3 px-3 py-4">
      <ChatMessageLoadingStatus {...scope} />
      <Skeleton className="h-10 w-2/3 rounded-2xl" />
      <Skeleton className="ml-auto h-10 w-1/2 rounded-2xl" />
      <Skeleton className="h-10 w-1/3 rounded-2xl" />
    </div>
  );
}
