import { it, expect, vi } from 'vitest';
const m = vi.hoisted(() => ({ scopes: [] as unknown[], metadata: vi.fn(), events: vi.fn() }));
vi.mock('@/live/featureRouter', () => ({ withFeatureBackend: async (_feature: string, providers: { icp(ctx: unknown): unknown }, scope: unknown) => { m.scopes.push(scope); return providers.icp({ target: 'owner-group' }); } }));
vi.mock('@/live/features/messaging', () => ({ getLiveGroupMetadata: m.metadata }));
vi.mock('@/live/features/events', () => ({ listLiveEvents: m.events }));
import { getIcpNotificationRoute } from './icpNotificationRoute';
it('opens the exact chat message using the conversation owner', async () => {
  m.metadata.mockResolvedValue({ kind: 'group' });
  expect(await getIcpNotificationRoute({} as never, { kind: 'message_chat', relatedId: null, club: 'chat', messageId: 'message-7' })).toBe('/groups/chat?message=message-7');
  expect(m.scopes).toContainEqual({ conversationId: 'chat' });
});
it('looks up a photo reminder event in its owner group', async () => {
  m.events.mockResolvedValue([{ id: 'event', team_id: ['team'] }]);
  expect(await getIcpNotificationRoute({} as never, { kind: 'photo_prompt_reminder', relatedId: 'event', club: 'club', messageId: null })).toBe('/media?team=team&event=event&upload=1');
  expect(m.scopes).toContainEqual({ eventId: 'event' });
});
it.each(['message_chat', 'message_mention', 'message_reply'])('opens %s with the real encrypted message ID, not its queue dedup key', async kind => {
  m.metadata.mockResolvedValue({ kind: 'direct' });
  expect(await getIcpNotificationRoute({} as never, {
    kind, relatedId: 'dm-42', club: 'dm-42', messageId: 'encrypted-dm-42-19c2-message',
  })).toBe('/messages/dm/dm-42?message=19c2-message');
});
it('normalizes an existing encrypted alert even when a DM has no group metadata', async () => {
  m.metadata.mockRejectedValueOnce(new Error('not found'));
  expect(await getIcpNotificationRoute({} as never, {
    kind: 'message_chat', relatedId: 'dm-42', club: 'dm-42', messageId: 'encrypted-dm-42-19c2-message',
  })).toBe('/messages/dm/dm-42?message=19c2-message');
});
it.each(['pitch_board_half_time', 'pitch_board_full_time'])('opens the linked match for %s', async kind => {
  expect(await getIcpNotificationRoute({} as never, {
    kind, relatedId: 'evt-match', club: 'club', messageId: null,
  })).toBe(kind === 'pitch_board_half_time' ? '/events/evt-match?openPitchBoard=1' : '/events/evt-match');
});

it('opens the exact group Pitch Board when a substitution alert carries a match', async () => {
  expect(await getIcpNotificationRoute({} as never, {
    kind: 'pitch_board_substitution', relatedId: 'event-group-coaches\u001fevt-match',
    club: 'club', messageId: null,
  })).toBe('/events/evt-match/groups/coaches/pitch?openPitchBoard=1');
});
