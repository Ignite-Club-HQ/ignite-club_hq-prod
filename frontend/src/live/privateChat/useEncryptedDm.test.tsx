import { describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const f = vi.hoisted(() => ({ acquire: vi.fn() }));
vi.mock('./automaticSetup', () => ({ acquireAutomaticDevSetup: f.acquire, createAutomaticDevSetup: vi.fn() }));
vi.mock('../wsRealtime', () => ({ subscribeChatPokes: () => () => undefined, isChatWsHealthy: () => true }));

import { useEncryptedDm, isOptimisticSettled } from './useEncryptedDm';
import { PrivateChatError } from './scope';

describe('encryption inside the normal DM screen', () => {
  it('email mode never starts encryption and keeps the normal chat', () => {
    f.acquire.mockClear();
    const { result } = renderHook(() => useEncryptedDm('user-a', 'dm-1', false));
    expect(result.current.status).toBe('off');
    expect(f.acquire).not.toHaveBeenCalled();
  });
  it('existing chats with ordinary history stay ordinary', async () => {
    const discard = vi.fn();
    f.acquire.mockResolvedValue({ setup: { inspect: async () => ({ empty: false, session: [] }) }, release: vi.fn(), discard });
    const { result } = renderHook(() => useEncryptedDm('user-a', 'dm-2', true));
    await waitFor(() => expect(result.current.status).toBe('off'));
    expect(discard).toHaveBeenCalled();
  });
  it('a new ICP DM becomes encrypted once setup is ready', async () => {
    const session = { scope: { conversationId: 'dm-3' } };
    f.acquire.mockResolvedValue({ setup: { inspect: async () => ({ empty: true, session: [] }), advance: async () => ({ kind: 'ready', session }) }, release: vi.fn(), discard: vi.fn() });
    const { result } = renderHook(() => useEncryptedDm('user-a', 'dm-3', true));
    expect(result.current.status).toBe('setting-up');
    await waitFor(() => expect(result.current.status).toBe('ready'));
  });
  it('keeps sending held while the other device completes automatic background setup', async () => {
    f.acquire.mockResolvedValue({ setup: { inspect: async () => ({ empty: true, session: [] }), advance: async () => ({ kind: 'setup', code: '', waiting: true }) }, release: vi.fn(), discard: vi.fn() });
    const { result, unmount } = renderHook(() => useEncryptedDm('user-a', 'dm-4', true));
    await waitFor(() => expect(result.current.status).toBe('waiting'));
    unmount();
  });
  it('says encryption lives on another device and stops retrying when this browser cannot join', async () => {
    f.acquire.mockReset();
    f.acquire.mockRejectedValue(new PrivateChatError('replaced'));
    const { result, unmount } = renderHook(() => useEncryptedDm('user-a', 'dm-5', true));
    await waitFor(() => expect(result.current).toMatchObject({ status: 'setting-up', final: true }));
    await new Promise(r => setTimeout(r, 1800));
    expect(f.acquire).toHaveBeenCalledTimes(1);
    expect(result.current).toHaveProperty('replaceDevice');
    unmount();
  });
});

describe('isOptimisticSettled', () => {
  const item = { id: 'p', body: 'Hi', sentAtMs: 10_000, status: 'sending' as const };
  it('settles when the same text appears from this send', () => {
    expect(isOptimisticSettled(item, [{ author: 'me', body: 'Hi', sentAtMs: 10_200 }], undefined)).toBe(true);
  });
  it('does not settle on an older identical message', () => {
    expect(isOptimisticSettled(item, [{ author: 'me', body: 'Hi', sentAtMs: 1_000 }], undefined)).toBe(false);
  });
});
