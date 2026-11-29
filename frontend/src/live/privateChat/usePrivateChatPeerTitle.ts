import { useQuery } from '@tanstack/react-query';
import { withFeatureBackend } from '@/live/featureRouter';
import { getLiveDirectConversation } from '@/live/features/messaging';
import { getChatThreadLabel, rememberChatThreadLabel } from '@/lib/chatThreadLabelCache';
import { selectCachedProfileById } from '@/lib/profileCache';

const usable = (name?: string | null) => (name && !name.startsWith('pii-display-name:') ? name : null);

/** Other participant's saved real name for the encrypted DM header (label only, no message text). */
export function usePrivateChatPeerTitle(userId: string, conversationId: string): string | null {
  const cached = getChatThreadLabel(userId, 'dm', conversationId)?.title ?? null;
  const { data } = useQuery({
    queryKey: ['encrypted-dm-peer-title', userId, conversationId],
    queryFn: async () => {
      const conversation = await withFeatureBackend('messaging', {
        supabase: async () => null,
        icp: ctx => getLiveDirectConversation(ctx, conversationId),
      }, { shared: 'person' });
      if (!conversation) return null;
      const peer = conversation.participant_1 === userId ? conversation.participant_2 : conversation.participant_1;
      const { data: profile } = await selectCachedProfileById(peer);
      let name = usable(profile?.display_name);
      if (!name) {
        const unlocked = await withFeatureBackend('membership', {
          supabase: async () => new Map<string, string>(),
          icp: async ctx => {
            const { unlockNamesThroughMyClubs } = await import('@/live/clubScopedNames');
            return unlockNamesThroughMyClubs(ctx, [peer]);
          },
        }, { shared: 'person' });
        name = usable(unlocked.get(peer));
      }
      if (name) rememberChatThreadLabel(userId, 'dm', conversationId, { title: name, avatarUrl: profile?.avatar_url ?? null });
      return name;
    },
    staleTime: 5 * 60 * 1000,
    retry: 2,
  });
  return data ?? cached;
}
