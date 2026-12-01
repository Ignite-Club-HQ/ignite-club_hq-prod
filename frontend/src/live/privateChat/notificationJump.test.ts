import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dmJumpMessages, encryptedNotificationMessageId } from './notificationJump';
import { jumpToMessageInVirtualizedChat } from '@/lib/jumpToMessage';
import { isChatJumpActive } from '@/lib/chatJumpActive';

describe('encrypted notification jumps', () => {
  let cancel: (() => void) | undefined;
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { cancel?.(); cancel = undefined; vi.useRealTimers(); });

  it('targets the actual decrypted message instead of the notification dedup key', () => {
    expect(encryptedNotificationMessageId('dm-42', 'encrypted-dm-42-message-9')).toBe('message-9');
    expect(encryptedNotificationMessageId('dm-42', 'message-9')).toBe('message-9');
    expect(encryptedNotificationMessageId('dm-43', 'encrypted-dm-42-message-9')).toBe('encrypted-dm-42-message-9');
    expect(encryptedNotificationMessageId('dm-42', null)).toBeNull();
  });

  it('finds the notification message after delayed decryption with an empty ordinary history', async () => {
    let decrypted: { id: string }[] = [];
    const scroll = vi.fn(() => true);
    const highlight = vi.fn();
    const handle = { scrollToMessageId: scroll, scrollToIndex: vi.fn(), scrollToBottom: vi.fn() };
    const target = encryptedNotificationMessageId('dm-42', 'encrypted-dm-42-message-9');
    if (!target) throw new Error('Expected an exact target');
    cancel = jumpToMessageInVirtualizedChat(target,
      () => dmJumpMessages(true, decrypted, []), () => handle as never, highlight);
    expect(scroll).not.toHaveBeenCalled();
    decrypted = [{ id: 'message-8' }, { id: 'message-9' }];
    await vi.advanceTimersByTimeAsync(160);
    expect(highlight).toHaveBeenCalledWith('message-9');
    expect(scroll).toHaveBeenCalledWith('message-9', 'end');
    await vi.advanceTimersByTimeAsync(7000);
    expect(isChatJumpActive()).toBe(false);
  });

  it('keeps ordinary DM jumps on ordinary history and never substitutes it for encrypted history', () => {
    expect(dmJumpMessages(false, [{ id: 'ciphertext-view' }], [{ id: 'ordinary' }])).toEqual([{ id: 'ordinary' }]);
    expect(dmJumpMessages(true, [], [{ id: 'ordinary' }])).toEqual([]);
  });
});