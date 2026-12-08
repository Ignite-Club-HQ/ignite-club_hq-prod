import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeatureBackendContext } from './featureRouter';
const mocks = vi.hoisted(() => ({ location: vi.fn(), membership: vi.fn(), direct: vi.fn(), scopes: [] as unknown[] }));
vi.mock('./domains', () => ({
  connectLiveMessagingDomain: async () => ({ actor: { read_account_read_conversation_club: mocks.location } }),
  connectLiveClubDomain: async () => ({ actor: { read_has_club_membership: mocks.membership } }),
}));
vi.mock('./contentRouting', () => ({ readContentInScope: async (ctx: unknown, _area: unknown, _scope: unknown, read: (ctx: unknown) => unknown) => read(ctx) }));
vi.mock('./membershipRouting', () => ({ readMembershipInScope: async (ctx: unknown, scope: unknown, read: (ctx: unknown) => unknown) => { mocks.scopes.push(scope); return read(ctx); } }));
vi.mock('./features/messaging', () => ({ getLiveDirectConversation: mocks.direct }));
import { filterNotificationInboxScope, scopeNotificationInbox } from './notificationInboxScope';

beforeEach(() => { vi.clearAllMocks(); mocks.scopes.length = 0; });

describe('ICP notification club scope', () => {
  it('retains an encrypted DM alert when the authorized participants share the selected club', async () => {
    const encrypted = { id: 'encrypted-alert', club: 'dm-conversation', kind: 'message_chat' };
    const resolve = vi.fn().mockResolvedValue(true);
    expect(await filterNotificationInboxScope([encrypted], 'club-a', resolve)).toEqual([encrypted]);
    expect(resolve).toHaveBeenCalledExactlyOnceWith('dm-conversation');
  });
  it('resolves ordinary chat, mention, reply and reaction conversation scopes rather than comparing IDs to clubs', async () => {
    const rows = ['message_chat', 'message_mention', 'message_reply', 'message_reaction'].map(kind => ({ club: 'team-chat', kind }));
    const resolve = vi.fn().mockResolvedValue(true);
    expect(await filterNotificationInboxScope(rows, 'club-a', resolve)).toEqual(rows);
    expect(resolve).toHaveBeenCalledTimes(1);
  });
  it('excludes chats from other clubs and explicit access denials', async () => {
    expect(await filterNotificationInboxScope([{ club: 'foreign-dm', kind: 'message_chat' }], 'club-a', async () => false)).toEqual([]);
  });
  it('keeps non-chat notices strictly scoped to their recorded club', async () => {
    const own = { club: 'club-a', kind: 'event_invite' };
    expect(await filterNotificationInboxScope([own, { club: 'club-b', kind: 'event_invite' }], 'club-a', async () => true)).toEqual([own]);
  });
  it('shows a personal mock test in a club-filtered inbox', async () => {
    const test = { club: 'app', kind: 'native_test', body: 'Mock substitution test\u001fPlayer off: Alex · Player on: Jordan' };
    const generic = { club: 'app', kind: 'native_test', body: 'Test alert' };
    expect(await filterNotificationInboxScope([test, generic], 'club-a', async () => false)).toEqual([test]);
  });
  it('does not turn an unavailable authorization read into an empty inbox', async () => {
    await expect(filterNotificationInboxScope([{ club: 'dm', kind: 'message_chat' }], 'club-a', async () => { throw new Error('unavailable'); })).rejects.toThrow('unavailable');
  });
  it('checks both DM participants against the selected club at its membership authority', async () => {
    mocks.location.mockResolvedValue({ Ok: ['dm'] });
    mocks.direct.mockResolvedValue({ participant_1: 'rrkah-fqaaa-aaaaa-aaaaq-cai', participant_2: 'ryjl3-tyaaa-aaaaa-aaaba-cai' });
    mocks.membership.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    const rows = [{ club: 'encrypted-dm', kind: 'message_chat' }];
    expect(await scopeNotificationInbox({} as FeatureBackendContext, rows, 'club-a')).toEqual(rows);
    expect(mocks.membership).toHaveBeenCalledTimes(2);
    expect(mocks.membership.mock.calls.map(([principal, club]) => [principal.toText(), club])).toEqual([
      ['rrkah-fqaaa-aaaaa-aaaaq-cai', 'club-a'], ['ryjl3-tyaaa-aaaaa-aaaba-cai', 'club-a'],
    ]);
    expect(mocks.scopes).toEqual([{ clubId: 'club-a' }]);
  });
  it('does not show a DM when either participant no longer shares the selected club', async () => {
    mocks.location.mockResolvedValue({ Ok: ['dm'] });
    mocks.direct.mockResolvedValue({ participant_1: 'rrkah-fqaaa-aaaaa-aaaaq-cai', participant_2: 'ryjl3-tyaaa-aaaaa-aaaba-cai' });
    mocks.membership.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await scopeNotificationInbox({} as FeatureBackendContext, [{ club: 'dm', kind: 'message_chat' }], 'club-a')).toEqual([]);
  });
  it('distinguishes a definitive forbidden chat from unavailable location authority', async () => {
    const rows = [{ club: 'dm', kind: 'message_chat' }];
    mocks.location.mockResolvedValueOnce({ Err: 'Forbidden' });
    expect(await scopeNotificationInbox({} as FeatureBackendContext, rows, 'club-a')).toEqual([]);
    mocks.location.mockResolvedValueOnce({ Err: 'Club authority unavailable' });
    await expect(scopeNotificationInbox({} as FeatureBackendContext, rows, 'club-a')).rejects.toThrow('unavailable');
  });
});
