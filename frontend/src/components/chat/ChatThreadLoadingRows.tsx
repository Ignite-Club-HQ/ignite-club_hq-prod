import { useSyncExternalStore } from "react";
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
  // The status is part of its skeleton, not an independent timer. When a
  // cold open hands off to the visual-settle mask, it stays present from the
  // next render rather than disappearing/restarting for 160 ms.
  return (
    <div role="status" className="flex h-9 shrink-0 items-center gap-2.5">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground" aria-hidden="true">
        <Flame className="size-4" />
      </span>
      <span className="text-sm font-medium text-foreground">
        {decrypting ? "Decrypting messages…" : "Loading messages…"}
      </span>
    </div>
  );
}

/** The layout-settle masks use the same status and lifetime as the read
 * skeleton. Real message rows can already exist behind this mask; don't
 * remove the label until the existing reveal gate removes the mask. */
export function ChatMessageSettlingRows() {
  const widths = [82, 64, 96, 72, 88, 60, 78];
  return (
    <div className="flex flex-1 min-h-0 flex-col gap-3 pt-4">
      <ChatMessageLoadingStatus />
      <div aria-hidden="true" className="mt-auto flex min-h-0 flex-col justify-end gap-3 overflow-hidden">
        {widths.map((width, i) => (
          <div key={i} className="flex shrink-0" style={{ justifyContent: i % 2 === 0 ? "flex-start" : "flex-end" }}>
            <div className="h-10 rounded-2xl bg-muted animate-pulse" style={{ width: `${width}%`, maxWidth: "75%" }} />
          </div>
        ))}
      </div>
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
