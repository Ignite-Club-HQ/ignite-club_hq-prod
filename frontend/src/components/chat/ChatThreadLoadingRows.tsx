import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export function ChatThreadLoadingRows({ onRetryNames }: { onRetryNames?: () => void } = {}) {
  if (onRetryNames) {
    return (
      <div className="mt-auto space-y-2 p-4 text-center">
        <p role="status" className="text-sm text-muted-foreground">Sender names are taking longer than expected.</p>
        <Button variant="outline" size="sm" onClick={onRetryNames}>Try again</Button>
      </div>
    );
  }
  return (
    <div aria-busy="true" aria-label="Loading messages" role="status" className="mt-auto space-y-3 px-3 py-4">
      <Skeleton className="h-10 w-2/3 rounded-2xl" />
      <Skeleton className="ml-auto h-10 w-1/2 rounded-2xl" />
      <Skeleton className="h-10 w-1/3 rounded-2xl" />
    </div>
  );
}
