import { useCallback, useMemo, useState } from 'react';
import { chatProfileWorkset, initialChatSenderIds, type ProfileWorksetMessage } from '@/lib/chatProfileWorkset';

/** Sender IDs from the authorized first page, available before decryption.
 * Keep them in this mounted, account-scoped thread. */
export function useChatOpeningSenders(conversationId: string | undefined, viewerId: string | undefined) {
  const scope = JSON.stringify([conversationId, viewerId]);
  const [opening, setOpening] = useState<{ scope: string; ids: readonly string[] }>();
  const onOpeningSenders = useCallback((ids: readonly string[]) => {
    if (!ids.length) return;
    setOpening(previous => previous?.scope === scope ? previous : { scope, ids });
  }, [scope]);
  return { openingSenderIds: opening?.scope === scope ? opening.ids : undefined, onOpeningSenders };
}

export function useChatProfileWorkset(
  messages: readonly ProfileWorksetMessage[], conversationId: string | undefined,
  viewerId: string | undefined,
  reactions: readonly { group_message_id?: string; user_id?: string | null }[] = [],
  targetId?: string | null,
  openingSenderIds?: readonly string[],
) {
  const scope = JSON.stringify([conversationId, viewerId]);
  const [window, setWindow] = useState<{ scope: string; ids: readonly string[] }>();
  const onVisibleMessageIds = useCallback((ids: readonly string[]) => {
    setWindow(previous => previous?.scope === scope && JSON.stringify(previous.ids) === JSON.stringify(ids)
      ? previous : { scope, ids: [...ids] });
  }, [scope]);
  const initialSenderIds = useMemo(() => initialChatSenderIds(messages, viewerId, targetId), [messages, viewerId, targetId]);
  const visibleIds = window?.scope === scope ? window.ids : undefined;
  const ids = useMemo(() => {
    if (visibleIds !== undefined) return chatProfileWorkset(messages, visibleIds, reactions);
    // Reactions, forwards, and reply labels wait for the measured viewport.
    // Joining the early sender IDs keeps an in-flight read alive as rows decode.
    if (!targetId && openingSenderIds && initialSenderIds.every(id => openingSenderIds.includes(id))) return openingSenderIds;
    return initialSenderIds;
  }, [messages, visibleIds, reactions, targetId, openingSenderIds, initialSenderIds]);
  return { ids, initialSenderIds, onVisibleMessageIds };
}