import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { createEmptyUnreadMessageCounts } from './unreadMessageCounts';

const mocks = vi.hoisted(() => ({ inbox: vi.fn(), mark: vi.fn(), scopes: [] as unknown[] }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: () => { throw new Error('Email transport forbidden'); } } }));
vi.mock('@/live/domains', () => ({ connectLiveNotificationQueue: async () => ({ actor: { list_inbox: mocks.inbox } }) }));
vi.mock('@/live/features/notifications', () => ({ markLiveNotificationRead: mocks.mark }));
vi.mock('@/live/featureRouter', () => ({ withFeatureBackend: async (_feature: string, providers: { icp(ctx: unknown): Promise<unknown> }, scope: unknown) => {
  mocks.scopes.push(scope);
  return providers.icp({ target: {}, identity: {} });
} }));
import { markChatScopeNotificationsRead } from './markChatScopeRead';

const rows = [
  { id: 'encrypted-alert', kind: 'message_chat', club: 'dm-1', related_id: ['dm-1'], read: false },
  { id: 'mention', kind: 'message_mention', club: 'dm-1', related_id: ['dm-1'], read: false },
  { id: 'reply', kind: 'message_reply', club: 'dm-1', related_id: ['dm-1'], read: false },
  { id: 'other-chat', kind: 'message_chat', club: 'dm-2', related_id: ['dm-2'], read: false },
];
beforeEach(() => { vi.clearAllMocks(); mocks.scopes.length = 0; mocks.inbox.mockResolvedValue({ Ok: rows }); mocks.mark.mockResolvedValue(undefined); });
function setup() {
  const queryClient = new QueryClient();
  queryClient.setQueryData(['unread-message-counts', 'reader'], { ...createEmptyUnreadMessageCounts(), dms: { 'dm-1': 1, 'dm-2': 2 } });
  queryClient.setQueryData(['recent-notifications', 'reader', null], rows);
  return { queryClient, userId: 'reader', scope: { kind: 'dm' as const, conversationId: 'dm-1' }, decrementUnreadCount: vi.fn(), refreshUnreadCount: vi.fn() };
}
describe('opening an ICP chat', () => {
  it('clears the selected message indicator and persists its encrypted, mention and reply notices through their own scopes', async () => {
    const args = setup();
    await markChatScopeNotificationsRead(args);
    expect(args.queryClient.getQueryData(['unread-message-counts', 'reader'])).toMatchObject({ dms: { 'dm-2': 2 } });
    expect(mocks.inbox).toHaveBeenCalledWith('reader', [], 500);
    expect(mocks.mark.mock.calls.map(call => call[1])).toEqual(['encrypted-alert', 'mention', 'reply']);
    expect(mocks.scopes).toContainEqual(expect.objectContaining({ notificationId: 'encrypted-alert', attempts: 1 }));
    expect(args.queryClient.getQueryData(['recent-notifications', 'reader', null])).toEqual([
      ...rows.slice(0, 3).map(row => ({ ...row, read: true, is_read: true })), rows[3],
    ]);
  });
  it('keeps a failed notification unread and reconciles rather than claiming it was saved', async () => {
    const args = setup();
    mocks.mark.mockImplementation(async (_ctx, id) => { if (id === 'reply') throw new Error('offline'); });
    await markChatScopeNotificationsRead(args);
    const cached = args.queryClient.getQueryData<typeof rows>(['recent-notifications', 'reader', null]);
    expect(cached?.find(row => row.id === 'reply')?.read).toBe(false);
    expect(cached?.find(row => row.id === 'encrypted-alert')?.read).toBe(true);
    expect(args.refreshUnreadCount).toHaveBeenCalledOnce();
  });
});