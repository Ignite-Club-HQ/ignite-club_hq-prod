import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useInitialChatNames } from './useInitialChatNames';

afterEach(() => vi.useRealTimers());

describe('initial chat sender names', () => {
  it('waits for the first page to resolve all visible authors, then keeps the transcript open', () => {
    const hook = renderHook(({ scope, resolved }) => useInitialChatNames({
      enabled: true, scope, hasMessages: true, senderIds: ['one', 'two'],
      isResolved: id => resolved.includes(id),
    }), { initialProps: { scope: 'first viewer', resolved: ['one'] } });
    expect(hook.result.current).toBe(true);
    hook.rerender({ scope: 'first viewer', resolved: ['one', 'two'] });
    expect(hook.result.current).toBe(false);
    hook.rerender({ scope: 'first viewer', resolved: [] });
    expect(hook.result.current).toBe(false);
    hook.rerender({ scope: 'second viewer', resolved: [] });
    expect(hook.result.current).toBe(true);
  });

  it('keeps the transcript accessible if a name request never settles', () => {
    vi.useFakeTimers();
    const hook = renderHook(() => useInitialChatNames({
      enabled: true, scope: 'viewer and thread', hasMessages: true, senderIds: ['missing'], isResolved: () => false,
    }));
    expect(hook.result.current).toBe(true);
    act(() => vi.advanceTimersByTime(8_000));
    expect(hook.result.current).toBe(false);
  });
});
