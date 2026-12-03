import type { EncryptedOutgoingThread } from "@/live/privateChat/encryptedPreviewMemory";
import { buildDirectMessageInboxConversation } from "./inboxConversationBuilders";
import type { InboxConversation } from "./inboxReadModel";

type DirectConversation = Parameters<typeof buildDirectMessageInboxConversation>[0]["conversation"];
const submittedAt = (message: EncryptedOutgoingThread["messages"][number]) =>
  message.status === "confirmed" ? message.submittedAtMs : message.sentAtMs;

/** Project this device's outgoing sends after the stable server read model. */
export function withEncryptedOutgoingDms(
  rows: InboxConversation[], outgoing: readonly EncryptedOutgoingThread[], userId: string, query: string,
  isSupportUser: (peerId: string) => boolean,
): InboxConversation[] {
  if (!outgoing.length) return rows;
  const existing = new Map(rows.filter(row => row.type === "dm").map(row => [row.id, row]));
  const projected = new Map<string, InboxConversation>();
  for (const thread of outgoing) {
    const message = thread.messages.reduce((latest, item) => submittedAt(item) >= submittedAt(latest) ? item : latest);
    const previous = existing.get(thread.id);
    const support = isSupportUser(thread.peer.id);
    if (!previous && query && !(support ? "Ignite Support" : thread.peer.display_name)?.toLowerCase().includes(query)) continue;
    if (message.status === "confirmed" && previous && (Date.parse(previous.lastActivity) || 0) > message.sentAtMs) continue;
    const source = previous?.dmData as DirectConversation | undefined;
    const sentAt = new Date(message.sentAtMs).toISOString();
    const row = buildDirectMessageInboxConversation({
      conversation: {
        id: thread.id,
        updated_at: sentAt,
        other_user: source?.other_user?.display_name ? source.other_user : thread.peer,
        last_message: {
          text: message.body, created_at: sentAt, author_id: userId,
          encrypted_send_status: message.status === "confirmed" ? undefined : message.status,
        },
      },
      currentUserId: userId, unreadCount: previous?.unreadCount ?? 0, isSupport: support,
    });
    projected.set(row.id, { ...previous, ...row, canHide: previous?.canHide ?? false });
  }
  if (!projected.size) return rows;
  return [
    ...[...projected.values()].sort((a, b) => b.lastActivity.localeCompare(a.lastActivity)),
    ...rows.filter(row => row.type !== "dm" || !projected.has(row.id)),
  ];
}
