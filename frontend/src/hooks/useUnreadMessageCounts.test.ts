import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ query: vi.fn(), summaries: vi.fn(), mode: 'icp' }));
vi.mock('@tanstack/react-query', () => ({ useQuery: mocks.query, keepPreviousData: (value: unknown) => value }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('@/live/authBackendMode', () => ({ resolveAuthBackend: () => mocks.mode }));
vi.mock('@/live/featureRouter', () => ({ withFeatureBackend: (_feature: unknown, providers: { icp: (ctx: unknown) => unknown }) => providers.icp({}) }));
vi.mock('@/live/features/messaging', () => ({ myLiveUnreadCounts: mocks.summaries }));
vi.mock('@/lib/unreadMessageCounts', () => ({ createEmptyUnreadMessageCounts: () => ({ broadcast: 0, teams: {}, clubs: {}, groups: {}, dms: {} }), mergeUnreadMessageCounts: vi.fn(), fetchUnreadMessageCounts: vi.fn() }));
import { useUnreadMessageCounts } from './useUnreadMessageCounts';
beforeEach(() => { vi.clearAllMocks(); mocks.mode = 'icp'; });
describe('shared unread badge query', () => {
  it('preserves every canister bucket for inbox, navigation, and team cards', async () => {
    mocks.summaries.mockResolvedValue([
      { conversationId: 'dm-1', kind: 'dm', count: 3 },
      { conversationId: 'club-1', kind: 'club', count: 2 },
      { conversationId: 'team-1', kind: 'team', count: 1 },
      { conversationId: 'group-1', kind: 'group', count: 4 },
      { conversationId: 'broadcast', kind: 'broadcast', count: 5 },
    ]);
    useUnreadMessageCounts('member');
    const options = mocks.query.mock.calls[0][0];
    expect(await options.queryFn()).toEqual({ dms: { 'dm-1': 3 }, clubs: { 'club-1': 2 }, teams: { 'team-1': 1 }, groups: { 'group-1': 4 }, broadcast: 5 });
    expect(options.refetchOnMount).toBe('always');
  });
  it('keeps email-mode refresh behavior unchanged', () => {
    mocks.mode = 'supabase';
    useUnreadMessageCounts('member');
    expect(mocks.query.mock.calls[0][0].refetchOnMount).toBe(true);
  });
});