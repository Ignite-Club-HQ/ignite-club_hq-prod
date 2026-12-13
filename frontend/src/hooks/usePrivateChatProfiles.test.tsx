import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ read: vi.fn(), direct: vi.fn(), legacy: vi.fn(), routing: vi.fn() }));
vi.mock('@/live/featureRouter', () => ({ withFeatureBackend: async (_feature: string, providers: any, scope: unknown) => { mocks.routing(scope); return providers.icp({}); } }));
vi.mock('@/live/chatRelationshipProfiles', () => ({ readChatRelationshipProfiles: mocks.read, readDirectChatProfiles: mocks.direct }));
import { usePrivateChatProfiles } from './usePrivateChatProfiles';
import { PRIVATE_PROFILE_DISPLAY_LIFETIME_MS, retirePrivateProfileSession } from '@/live/privateProfileSession';
import { beginClubAdminInboxProfileHandoff, readClubAdminInboxProfile } from '@/live/clubAdminInboxProfileHandoff';
beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => vi.unstubAllEnvs());
describe('mounted private chat name lifetime', () => {
  it('keeps an authorized name on screen while looking up only the new sender', async () => {
    const first = { id: 'first', display_name: 'First sender', avatar_url: null };
    const last = { id: 'last', display_name: 'New sender', avatar_url: null };
    let finish: ((profiles: Map<string, typeof last>) => void) | undefined;
    mocks.read.mockResolvedValueOnce(new Map([['first', first]]))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const hook = renderHook(({ ids }) => usePrivateChatProfiles('chat', 'viewer', ids, true), { initialProps: { ids: ['first'] } });
    await waitFor(() => expect(hook.result.current('first')).toEqual(first));
    hook.rerender({ ids: [] });
    hook.rerender({ ids: ['first', 'last'] });
    expect(hook.result.current('first')).toEqual(first);
    expect(mocks.read.mock.calls[1][2]).toEqual(['last']);
    await act(async () => finish?.(new Map([['last', last]])));
    expect(hook.result.current('first')).toEqual(first);
    expect(hook.result.current('last')).toEqual(last);
  });

  it('uses a known club to route the exact chat lookup and retries an unresolved name', async () => {
    const profile = { id: 'person', display_name: 'Verified sender', avatar_url: null };
    mocks.read.mockResolvedValueOnce(new Map()).mockResolvedValueOnce(new Map([['person', profile]]));
    const hook = renderHook(() => usePrivateChatProfiles('chat', 'viewer', ['person'], true, 'group', undefined, undefined, 'club'));
    await waitFor(() => expect(hook.result.current.isResolved('person')).toBe(true));
    expect(hook.result.current('person')).toBeNull();
    expect(mocks.routing).toHaveBeenLastCalledWith({ clubId: 'club' });
    expect(mocks.read.mock.calls[0]?.slice(1, 3)).toEqual(['chat', ['person']]);
    act(() => hook.result.current.retry());
    await waitFor(() => expect(hook.result.current('person')).toEqual(profile));
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

  it('settles absent names only after the current relationship lookup finishes', async () => {
    let finish!: (profiles: Map<string, never>) => void;
    mocks.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const hook = renderHook(() => usePrivateChatProfiles('chat', 'viewer', ['missing'], true));
    expect(hook.result.current.isResolved('missing')).toBe(false);
    await act(async () => finish(new Map<string, never>()));
    expect(hook.result.current.isResolved('missing')).toBe(true);
    expect(hook.result.current.isResolved('someone-else')).toBe(false);
    expect(hook.result.current('missing')).toBeNull();
    const formerGetter = hook.result.current;
    act(() => retirePrivateProfileSession());
    expect(formerGetter.isResolved('missing')).toBe(false);
  });

  it('keeps the previous name during a renewal and clears it at the original deadline', async () => {
    vi.useFakeTimers();
    try {
      const profile = { id: 'person', display_name: 'Authorized', avatar_url: null };
      let finish: ((profiles: Map<string, typeof profile>) => void) | undefined;
      mocks.read.mockResolvedValueOnce(new Map([['person', profile]]))
        .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const hook = renderHook(() => usePrivateChatProfiles('chat', 'viewer', ['person'], true));
      await act(async () => vi.advanceTimersByTimeAsync(PRIVATE_PROFILE_DISPLAY_LIFETIME_MS - 1));
      expect(mocks.read).toHaveBeenCalledTimes(2);
      expect(hook.result.current('person')).toEqual(profile);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(hook.result.current('person')).toBeNull();
      await act(async () => finish?.(new Map([['person', profile]])));
      expect(hook.result.current('person')).toEqual(profile);
      hook.unmount();
    } finally { vi.useRealTimers(); }
  });

  it('retries a transient foreground read without requiring a viewport or focus change', async () => {
    vi.useFakeTimers();
    try {
      const profile = { id: 'person', display_name: 'Authorized', avatar_url: null };
      mocks.read.mockRejectedValueOnce(new Error('Network error')).mockResolvedValueOnce(new Map([['person', profile]]));
      const hook = renderHook(() => usePrivateChatProfiles('chat', 'viewer', ['person'], true));
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(mocks.read).toHaveBeenCalledTimes(2);
      expect(hook.result.current('person')).toEqual(profile);
      hook.unmount();
    } finally { vi.useRealTimers(); }
  });

  it('expires foreground names and withholds them during refused reauthorization', async () => {
    vi.useFakeTimers();
    try {
      mocks.read.mockResolvedValueOnce(new Map([['person', { id: 'person', display_name: 'Allowed' }]])).mockRejectedValueOnce(new Error('Removed'));
      const hook = renderHook(() => usePrivateChatProfiles('chat', 'viewer', ['person'], true));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(hook.result.current('person')?.display_name).toBe('Allowed');
      await act(async () => { await vi.advanceTimersByTimeAsync(PRIVATE_PROFILE_DISPLAY_LIFETIME_MS); });
      expect(hook.result.current('person')).toBeNull();
      expect(mocks.read).toHaveBeenCalledTimes(2);
      hook.unmount();
    } finally { vi.useRealTimers(); }
  });
  it('drops mounted labels immediately when the active session retires', async () => {
    mocks.read.mockResolvedValue(new Map([['person', { id: 'person', display_name: 'Old session' }]]));
    const hook = renderHook(() => usePrivateChatProfiles('chat', 'viewer', ['person'], true));
    await waitFor(() => expect(hook.result.current('person')?.display_name).toBe('Old session'));
    const priorGetter = hook.result.current;
    act(() => retirePrivateProfileSession());
    expect(hook.result.current('person')).toBeNull();
    expect(priorGetter('person')).toBeNull();
    expect(mocks.read.mock.calls[0][3].aborted).toBe(true);
    act(() => { window.dispatchEvent(new Event('pageshow')); });
    expect(mocks.read).toHaveBeenCalledOnce();
  });
  it('aborts pending names on backgrounding and ignores their late reply', async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(new Map([['person', { id: 'person', display_name: 'Reauthorized' }]]));
    const hook = renderHook(() => usePrivateChatProfiles('chat', 'viewer', ['person'], true));
    await waitFor(() => expect(mocks.read).toHaveBeenCalledOnce());
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(mocks.read.mock.calls[0][3].aborted).toBe(true);
    await act(async () => finish(new Map([['person', { id: 'person', display_name: 'Retired' }]])));
    expect(hook.result.current('person')).toBeNull();
    act(() => { window.dispatchEvent(new Event('pageshow')); });
    await waitFor(() => expect(hook.result.current('person')?.display_name).toBe('Reauthorized'));
  });
  it('clears disclosed names while hidden and requires new authorization on return', async () => {
    mocks.read.mockResolvedValueOnce(new Map([['person', { id: 'person', display_name: 'Allowed' }]])).mockRejectedValueOnce(new Error('Removed'));
    const hook = renderHook(() => usePrivateChatProfiles('chat', 'viewer', ['person'], true));
    await waitFor(() => expect(hook.result.current('person')?.display_name).toBe('Allowed'));
    const priorGetter = hook.result.current;
    const state = vi.spyOn(document, 'visibilityState', 'get');
    try {
      state.mockReturnValue('hidden');
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(hook.result.current('person')).toBeNull();
      state.mockReturnValue('visible');
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(priorGetter('person')).toBeNull();
      await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
      expect(hook.result.current('person')).toBeNull();
    } finally { state.mockRestore(); }
  });
  it('refreshes unanswered DM names when its known shared club arrives and drops them on club change', async () => {
    mocks.direct.mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(new Map([['person', { id: 'person', display_name: 'Club name' }]]))
      .mockImplementationOnce(() => new Promise(() => {}));
    const hook = renderHook(({ club }) => usePrivateChatProfiles('dm', 'viewer', ['person'], true, 'direct', undefined, club), { initialProps: { club: undefined as string | undefined } });
    await waitFor(() => expect(mocks.direct).toHaveBeenCalledTimes(1));
    hook.rerender({ club: 'club-a' });
    await waitFor(() => expect(hook.result.current('person')?.display_name).toBe('Club name'));
    expect(mocks.direct.mock.calls[1][4]).toBe('club-a');
    hook.rerender({ club: 'club-b' });
    expect(hook.result.current('person')).toBeNull();
    expect(mocks.direct.mock.calls[1][3].aborted).toBe(true);
  });
  it('routes broadcast names to the app service rather than conversation discovery', async () => {
    mocks.read.mockResolvedValue(new Map([['person', { id: 'person', display_name: 'Reader' }]]));
    const hook=renderHook(({ message }) => usePrivateChatProfiles('broadcast', 'viewer', ['person'], true, 'group', message), { initialProps: { message: 'msg-broadcast-1' } });
    await waitFor(() => expect(hook.result.current('person')?.display_name).toBe('Reader'));
    expect(mocks.routing).toHaveBeenCalledWith({ shared: 'app' });
    expect(mocks.read.mock.calls[0][4]).toBe('msg-broadcast-1');
    hook.rerender({ message: 'msg-broadcast-2' });
    expect(hook.result.current('person')).toBeNull();
  });
  it('uses only the direct reader and clears names when switching chat purpose', async () => {
    mocks.direct.mockResolvedValue(new Map([['person', { id: 'person', display_name: 'Direct name' }]]));
    mocks.read.mockRejectedValue(new Error('Not a group'));
    const hook = renderHook(({ kind }) => usePrivateChatProfiles('chat', 'viewer', ['person'], true, kind), { initialProps: { kind: 'direct' as 'direct' | 'group' } });
    await waitFor(() => expect(hook.result.current('person')?.display_name).toBe('Direct name'));
    expect(mocks.read).not.toHaveBeenCalled();
    hook.rerender({ kind: 'group' });
    expect(hook.result.current('person')).toBeNull();
  });
  it('retires an old viewport read and withholds its late names', async () => {
    let finish: ((value: unknown) => void) | undefined;
    mocks.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(new Map([['new', { id: 'new', display_name: 'Current', avatar_url: null }]]));
    const hook = renderHook(({ ids }) => usePrivateChatProfiles('chat', 'viewer', ids, true), { initialProps: { ids: ['old'] } });
    hook.rerender({ ids: ['new'] });
    await waitFor(() => expect(hook.result.current('new')?.display_name).toBe('Current'));
    await act(async () => finish?.(new Map([['old', { display_name: 'Retired' }]])));
    expect(hook.result.current('old')).toBeNull();
    expect(hook.result.current('new')?.display_name).toBe('Current');
    expect(mocks.read.mock.calls[0][3].aborted).toBe(true);
  });
  it('reveals names after its own read and clears them immediately on audience change', async () => {
    mocks.read.mockResolvedValueOnce(new Map([['person', { id: 'person', display_name: 'Allowed name', avatar_url: null }]]))
      .mockImplementationOnce(() => new Promise(() => {}));
    const hook = renderHook(({ chat }) => usePrivateChatProfiles(chat, 'viewer', ['person'], true), { initialProps: { chat: 'a' } });
    await waitFor(() => expect(hook.result.current('person')?.display_name).toBe('Allowed name'));
    hook.rerender({ chat: 'b' });
    expect(hook.result.current('person')).toBeNull();
    expect(mocks.read.mock.calls[0][3].aborted).toBe(true);
  });
  it('does not publish a delayed reply for the previous account', async () => {
    let finish: ((value: unknown) => void) | undefined;
    mocks.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(new Map());
    const hook = renderHook(({ viewer }) => usePrivateChatProfiles('chat', viewer, ['person'], true), { initialProps: { viewer: 'a' } });
    hook.rerender({ viewer: 'b' });
    await act(async () => { finish?.(new Map([['person', { display_name: 'Old private name' }]])); });
    expect(hook.result.current('person')).toBeNull();
  });
  it('stays inert on hosted screens and keeps denied reads neutral', async () => {
    const hook = renderHook(({ enabled }) => usePrivateChatProfiles('chat', 'viewer', ['person'], enabled), { initialProps: { enabled: false } });
    expect(mocks.read).not.toHaveBeenCalled();
    mocks.read.mockRejectedValue(new Error('Denied'));
    hook.rerender({ enabled: true });
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
    expect(hook.result.current('person')).toBeNull();
  });
  it('prioritizes the first 100 current authors instead of failing a long chat history', async () => {
    const ids = Array.from({ length: 130 }, (_, i) => `person-${i}`);
    mocks.read.mockResolvedValue(new Map());
    renderHook(() => usePrivateChatProfiles('chat', 'viewer', ids, true));
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
    expect(mocks.read.mock.calls[0][2]).toEqual(ids.slice(0, 100).sort());
  });
});

describe('DEV club admin inbox profile handoff', () => {
  const clubId = '12345678-1234-1234-1234-123456789012';
  const member = { id: 'member', display_name: 'Taylor', avatar_url: 'avatar' };
  const threadId = `club-admin-${clubId}-${member.id}`;

  beforeEach(() => vi.stubEnv('IGNITE_LIVE_OPENCLOUD_ENV', 'opencloud-dev'));

  it('uses the authorized name on the first render and revalidates the header and visible names together', async () => {
    let reject: (reason: Error) => void = () => {};
    mocks.read.mockImplementationOnce(() => new Promise((_, deny) => { reject = deny; }));
    beginClubAdminInboxProfileHandoff('viewer')(threadId, clubId, member, Date.now() + PRIVATE_PROFILE_DISPLAY_LIFETIME_MS);
    const frames: (string | null | undefined)[] = [];
    const hook = renderHook(() => {
      const getProfile = usePrivateChatProfiles(threadId, 'viewer', ['member', 'other', 'member'], true);
      frames.push(getProfile('member')?.display_name);
      return getProfile;
    });

    expect(frames[0]).toBe('Taylor');
    expect(hook.result.current('member')).toEqual(member);
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.read.mock.calls[0][2]).toEqual(['member', 'other']);
    await act(async () => reject(new Error('Club admin access removed')));
    expect(hook.result.current('member')).toBeNull();
    expect(readClubAdminInboxProfile('viewer', threadId, 'member')).toBeUndefined();
  });

  it('keeps the original expiry and refuses another account, member or thread', async () => {
    vi.useFakeTimers();
    try {
      const publish = beginClubAdminInboxProfileHandoff('viewer');
      publish(threadId, clubId, member, Date.now() + 250);
      expect(readClubAdminInboxProfile('different-viewer', threadId, 'member')).toBeUndefined();
      expect(readClubAdminInboxProfile('viewer', threadId, 'another-member')).toBeUndefined();
      expect(readClubAdminInboxProfile('viewer', `${threadId}-other`, 'member')).toBeUndefined();
      mocks.read.mockImplementationOnce(() => new Promise(() => {}));
      const hook = renderHook(() => usePrivateChatProfiles(threadId, 'viewer', ['member'], true));
      expect(hook.result.current('member')).toEqual(member);
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(hook.result.current('member')).toBeNull();
      hook.unmount();
    } finally { vi.useRealTimers(); }
  });

  it('discards pre-background and retired account handoffs and hides them outside DEV', () => {
    const publish = beginClubAdminInboxProfileHandoff('viewer');
    const deadline = Date.now() + PRIVATE_PROFILE_DISPLAY_LIFETIME_MS;
    publish(threadId, clubId, member, deadline);
    vi.stubEnv('IGNITE_LIVE_OPENCLOUD_ENV', 'opencloud-prod');
    expect(readClubAdminInboxProfile('viewer', threadId, 'member')).toBeUndefined();
    vi.stubEnv('IGNITE_LIVE_OPENCLOUD_ENV', 'opencloud-dev');
    act(() => window.dispatchEvent(new Event('pagehide')));
    publish(threadId, clubId, member, deadline);
    expect(readClubAdminInboxProfile('viewer', threadId, 'member')).toBeUndefined();
    const current = beginClubAdminInboxProfileHandoff('viewer');
    current(threadId, clubId, member, deadline);
    expect(readClubAdminInboxProfile('viewer', threadId, 'member')?.profile).toEqual(member);
    act(() => retirePrivateProfileSession());
    current(threadId, clubId, member, deadline);
    expect(readClubAdminInboxProfile('viewer', threadId, 'member')).toBeUndefined();
  });
});
