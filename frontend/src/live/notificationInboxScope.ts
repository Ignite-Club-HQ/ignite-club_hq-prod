import type { FeatureBackendContext } from './featureRouter';
import { capturePrivateProfileSession } from './privateProfileSession';

type InboxRow = { club: string; kind: string; body?: string };
const chatKinds = new Set(['message_chat', 'message_mention', 'message_reply', 'message_reaction']);

/** Queue chat scopes are conversation IDs, not club IDs. Resolve before filtering. */
export async function filterNotificationInboxScope<T extends InboxRow>(
  rows: readonly T[], clubId: string, resolveChat: (conversationId: string) => Promise<boolean>,
): Promise<T[]> {
  const scopes = [...new Set(rows.filter(row => chatKinds.has(row.kind)).map(row => row.club))];
  const allowed = new Set<string>();
  for (let index = 0; index < scopes.length; index += 4) {
    await Promise.all(scopes.slice(index, index + 4).map(async id => {
      if (await resolveChat(id)) allowed.add(id);
    }));
  }
  return rows.filter(row => {
    if (row.kind === 'native_test' && row.club === 'app' && row.body?.startsWith('Mock substitution test\u001f')) return true;
    return chatKinds.has(row.kind) ? allowed.has(row.club) : row.club === clubId;
  });
}

export async function scopeNotificationInbox<T extends InboxRow>(ctx: FeatureBackendContext, rows: readonly T[], clubId: string): Promise<T[]> {
  const active = capturePrivateProfileSession();
  const result = await filterNotificationInboxScope(rows, clubId, async conversationId => {
    const [{ readContentInScope }, { connectLiveMessagingDomain }] = await Promise.all([
      import('./contentRouting'), import('./domains'),
    ]);
    return readContentInScope(ctx, 'messaging', { conversationId }, async owner => {
      const { actor } = await connectLiveMessagingDomain(owner.target, owner.identity);
      const location = await actor.read_account_read_conversation_club(conversationId);
      active();
      if ('Err' in location) {
        // Current explicit denials hide stale notices; unavailable authority is not a denial.
        if (/^(Forbidden|Not a participant|Conversation not found|.*access forbidden)$/.test(location.Err)) return false;
        throw new Error('Notification chat location unavailable');
      }
      const club = location.Ok[0];
      if (club !== 'dm') return club === clubId;
      const { getLiveDirectConversation } = await import('./features/messaging');
      const conversation = await getLiveDirectConversation(owner, conversationId);
      active();
      const [{ readMembershipInScope }, { connectLiveClubDomain }, { Principal }] = await Promise.all([
        import('./membershipRouting'), import('./domains'), import('@icp-sdk/core/principal'),
      ]);
      return readMembershipInScope(ctx, { clubId }, async membership => {
        const { actor: clubs } = await connectLiveClubDomain(membership.target, membership.identity);
        const participants = [conversation.participant_1, conversation.participant_2];
        const shared = await Promise.all(participants.map(id => clubs.read_has_club_membership(Principal.fromText(id), clubId)));
        active();
        return shared.every(Boolean);
      });
    });
  });
  active();
  return result;
}
