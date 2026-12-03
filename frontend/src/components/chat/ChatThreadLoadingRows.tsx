import { Skeleton } from "@/components/ui/skeleton";

export function ChatThreadLoadingRows() {
  return (
    <div aria-busy="true" aria-label="Loading messages" role="status" className="mt-auto space-y-3 px-3 py-4">
      <Skeleton className="h-10 w-2/3 rounded-2xl" />
      <Skeleton className="ml-auto h-10 w-1/2 rounded-2xl" />
      <Skeleton className="h-10 w-1/3 rounded-2xl" />
    </div>
  );
}
