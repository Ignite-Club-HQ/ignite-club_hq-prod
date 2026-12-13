import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useInitialChatNames } from './useInitialChatNames';

afterEach(() => vi.useRealTimers());

describe('initial chat sender names', () => {
  it('waits for the first page to resolve all visible authors, then keeps the transcript open', () => {
    const hook = renderHook(({ scope, resolved }) => useInitialChatNames({
      enabled: true, scope, hasMessages: true, senderIds: ['one', 'two'],
      isResolved: id => resolved.includes(id), onRetry: vi.fn(),
    }), { initialProps: { scope: 'first viewer', resolved: ['one'] } });
    expect(hook.result.current.waiting).toBe(true);
    hook.rerender({ scope: 'first viewer', resolved: ['one', 'two'] });
    expect(hook.result.current.waiting).toBe(false);
    hook.rerender({ scope: 'first viewer', resolved: [] });
    expect(hook.result.current.waiting).toBe(false);
    hook.rerender({ scope: 'second viewer', resolved: [] });
    expect(hook.result.current.waiting).toBe(true);
  });

  it('offers a retry without opening the transcript with missing names', () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const hook = renderHook(({ resolved }) => useInitialChatNames({
      enabled: true, scope: 'viewer and thread', hasMessages: true, senderIds: ['missing'],
      isResolved: () => resolved, onRetry: retry,
    }), { initialProps: { resolved: false } });
    expect(hook.result.current.waiting).toBe(true);
    act(() => vi.advanceTimersByTime(8_000));
    expect(hook.result.current.waiting).toBe(true);
    expect(hook.result.current.timedOut).toBe(true);
    act(() => hook.result.current.retry());
    expect(retry).toHaveBeenCalledOnce();
    expect(hook.result.current.timedOut).toBe(false);
    hook.rerender({ resolved: true });
    expect(hook.result.current.waiting).toBe(false);
  });
});
