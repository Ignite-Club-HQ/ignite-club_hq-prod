import type { QueryClient } from '@tanstack/react-query';
import { notificationKeys } from '@/lab/notificationQueryKeys';

export interface ChatNotificationRow {
  id: string;
  kind?: string;
  type?: string;
  read?: boolean;
  is_read?: boolean;
  club?: string | null;
  related_id?: string | readonly string[] | null;
}

export function matchesChatNotification(row: ChatNotificationRow, conversationId: string): boolean {
  if (!['message_chat', 'message_mention', 'message_reply', 'message_reaction'].includes(row.kind ?? row.type ?? '')) return false;
  const related = Array.isArray(row.related_id) ? row.related_id[0] : row.related_id;
  return row.club === conversationId || related === conversationId;
}

/** Only acknowledged notification IDs are patched; unrelated chats stay unread. */
export function updateReadNotificationCaches(queryClient: QueryClient, userId: string, ids: readonly string[]): void {
  if (!ids.length) return;
  const read = new Set(ids);
  for (const root of [notificationKeys.lists, notificationKeys.recent]) {
    queryClient.setQueriesData<ChatNotificationRow[]>({ queryKey: [...root, userId] }, rows =>
      rows?.map(row => read.has(row.id) ? { ...row, read: true, is_read: true } : row));
  }
}