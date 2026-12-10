import { ImageIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { readThreadPreview, subscribeThreadPreviews, type ThreadPreviewRef } from "@/live/threadPreviewMemory";
import { formatMessagePreview as stripMentionFormatting } from "@/lib/messagePreview";
import {
  abbreviateClubName,
  getFirstName,
  isSystemReminderText,
} from "@/features/messaging/inbox/inboxPresentation";

interface MessagePreviewProps {
  text?: string;
  encryptedThreadPreview?: ThreadPreviewRef;
  imageUrl?: string | null;
  author?: string;
  hasUnread?: boolean;
  fallback: string;
  isAnnouncement?: boolean;
  eventTitles?: Record<string, string>;
  vaultFolderNames?: Record<string, string>;
  vaultFileNames?: Record<string, string>;
}

export const MessagePreview = ({
  text,
  encryptedThreadPreview,
  imageUrl,
  author,
  fallback,
  isAnnouncement,
  eventTitles,
  vaultFolderNames,
  vaultFileNames,
}: MessagePreviewProps) => {
  const decrypted = useSyncExternalStore(
    encryptedThreadPreview ? subscribeThreadPreviews : noPreviewSubscription,
    () => readThreadPreview(encryptedThreadPreview),
    () => undefined,
  );
  const previewText = text?.trim() ? text : decrypted;
  const hasText = !!previewText?.trim();
  const isImageOnly = !hasText && imageUrl;
  const hasTextAndImage = hasText && imageUrl;

  const displayText = hasText
    ? stripMentionFormatting(previewText!, { eventTitles, vaultFolderNames, vaultFileNames })
    : null;

  if (encryptedThreadPreview && !hasText && !imageUrl) {
    return encryptedThreadPreview.cacheOnly ? <span className="text-muted-foreground">Encrypted message</span> : null;
  }

  if (!hasText && !imageUrl && !author) {
    return <span className="text-muted-foreground">{fallback || "No messages yet"}</span>;
  }

  const systemReminder = isSystemReminderText(previewText);

  return (
    <span className={`line-clamp-2 ${systemReminder ? 'italic text-muted-foreground/80' : ''}`}>
      {(isImageOnly || hasTextAndImage) && (
        <ImageIcon className="h-3.5 w-3.5 inline-block align-text-bottom mr-0.5 text-muted-foreground" />
      )}
      {author && !systemReminder && (
        <span className="font-semibold text-foreground">
          {isAnnouncement ? abbreviateClubName(author) : getFirstName(author)}:{" "}
        </span>
      )}
      {displayText ?? (isImageOnly ? "Image" : "No messages yet")}
    </span>
  );
};

const noPreviewSubscription = () => () => undefined;
