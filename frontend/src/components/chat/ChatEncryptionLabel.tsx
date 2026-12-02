import { LockKeyhole } from "lucide-react";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";
import { threadEncryptionBuild } from "@/live/threadEncryptionMode";

export function sharedChatEncryptionEnabled(): boolean {
  return threadEncryptionBuild() && isFeatureRoutedToIcp("messaging");
}

export function ChatEncryptionLabel({ id }: { id: string }) {
  return (
    <p id={id} className="mt-0.5 flex items-center gap-1 text-xs leading-tight text-muted-foreground">
      <LockKeyhole className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>New messages encrypted</span>
    </p>
  );
}
