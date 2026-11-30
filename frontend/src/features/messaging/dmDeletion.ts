import { supabase } from '@/integrations/supabase/client';
import { withFeatureBackend } from '@/live/featureRouter';
import { clearMessageCache } from '@/lib/messageCache';
import { clearMessagesPageCache } from '@/lib/messagesPageCache';
import { clearStoredChatDraft } from '@/hooks/useChatDraft';

export type DmDeletionScope = 'me' | 'everyone';

async function pruneEncryptedCopy(account: string, conversationId: string, cutoff: number): Promise<void> {
  const [{ markDmDeletionCutoff }, memory, backup] = await Promise.all([
    import('@/live/privateChat/deletionCutoffs'),
    import('@/live/privateChat/encryptedPreviewMemory'),
    import('@/live/privateChat/automaticSetup'),
  ]);
  markDmDeletionCutoff(account, conversationId, cutoff);
  memory.clearEncryptedThread(account, conversationId);
  try {
    const connection = await backup.acquireAutomaticDevSetup(account, conversationId);
    if (!connection) return;
    try {
      const progress = await connection.setup.advance();
      if (progress.kind === 'ready') await progress.session.pruneHistory(cutoff);
    } finally { connection.release(); }
  } catch {
    // The server and local cutoff still hide the old history. A later authorized
    // open can prune the sealed copy without weakening the encryption session.
  }
}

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

  await pruneEncryptedCopy(userId, conversationId, deletedAt);
  clearMessageCache('dm', conversationId);
  clearStoredChatDraft(conversationId);
  clearMessagesPageCache();
  return deletedAt;
}
