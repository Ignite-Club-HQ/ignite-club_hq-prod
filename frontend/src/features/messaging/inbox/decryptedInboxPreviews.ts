import type { EncryptedPreview } from "@/live/privateChat/encryptedPreviewMemory";
import type { InboxConversation } from "./inboxReadModel";
import type { buildDirectMessageInboxConversation } from "./inboxConversationBuilders";

type DirectConversation = Parameters<typeof buildDirectMessageInboxConversation>[0]["conversation"];

export function needsColdEncryptedInboxRefresh(
  cached: readonly DirectConversation[] | undefined, previews: ReadonlyMap<string, EncryptedPreview>,
): boolean {
  return !previews.size && !!cached?.some(conversation => conversation.last_message?.encrypted_message_count);
}

/** During the first authorized read, don't paint cached rows with placeholder text. */
export function withoutUnreadyEncryptedInboxPreviews(rows: InboxConversation[]): InboxConversation[] {
  return rows.filter(row => {
    if (row.type !== "dm") return true;
    const last = (row.dmData as DirectConversation | undefined)?.last_message;
    return !last?.encrypted_message_count || !!last.text;
  });
}

/** Update visible text immediately while the parent inbox retains its settled row order. */
export function withDecryptedInboxPreviews(
  rows: InboxConversation[], previews: ReadonlyMap<string, EncryptedPreview>, userId: string,
): InboxConversation[] {
  if (!previews.size) return rows;
  return rows.map(row => {
    if (row.type !== "dm") return row;
    const source = row.dmData as DirectConversation | undefined;
    const last = source?.last_message;
    const preview = previews.get(row.id);
    if (!source || !last?.encrypted_message_count || !preview) return row;
    const created_at = new Date(preview.sentAtMs).toISOString();
    return {
      ...row,
      lastMessage: { ...row.lastMessage, text: preview.text, created_at,
        author: preview.authorId === userId ? "You" : source.other_user?.display_name || "" },
      dmData: { ...source, last_message: { ...last, text: preview.text, author_id: preview.authorId, created_at } },
    };
  });
}
