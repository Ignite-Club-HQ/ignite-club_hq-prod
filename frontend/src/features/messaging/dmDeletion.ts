import { supabase } from '@/integrations/supabase/client';
import { withFeatureBackend } from '@/live/featureRouter';
import { clearMessageCache } from '@/lib/messageCache';
import { clearMessagesPageCache } from '@/lib/messagesPageCache';
import { clearStoredChatDraft } from '@/hooks/useChatDraft';

export type DmDeletionScope = 'me' | 'everyone';

export async function deleteDmConversation(input: {
  userId: string;
  conversationId: string;
  scope: DmDeletionScope;
}): Promise<number> {
  const { userId, conversationId, scope } = input;
  const deletedAt = await withFeatureBackend('messaging', {
    supabase: async () => {
      const rpc = supabase.rpc as unknown as (name: string, args: { p_conversation_id: string }) => Promise<{ data: boolean | null; error: { message: string } | null }>;
      const { data, error } = await rpc(scope === 'me' ? 'delete_dm_for_me' : 'delete_dm_for_everyone', { p_conversation_id: conversationId });
      if (error) throw error;
      if (data !== true) throw new Error(scope === 'me' ? 'Direct conversation not found' : 'Participant app admin required');
      return Date.now();
    },
    icp: async ctx => {
      const { deleteLiveDirectConversationForMe, deleteLiveDirectConversationForEveryone } = await import('@/live/features/messaging');
      const result = scope === 'me'
        ? await deleteLiveDirectConversationForMe(ctx, conversationId)
        : await deleteLiveDirectConversationForEveryone(ctx, conversationId);
      return Number(result);
    },
  }, { conversationId });

  const { invalidateDmConversation } = await import("@/live/privateChat/automaticSetup");
  invalidateDmConversation(userId, conversationId);
  clearMessageCache('dm', conversationId);
  clearStoredChatDraft(conversationId);
  clearMessagesPageCache();
  return deletedAt;
}
