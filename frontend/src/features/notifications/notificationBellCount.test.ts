import { describe, expect, it } from 'vitest';
import { notificationBellCount } from './notificationBellCount';

describe('notification bell count', () => {
  it('shows 2 for two unread ICP notices even when the auth count is zero', () => {
    expect(notificationBellCount(true, [{ is_read: false }, { is_read: false }, { is_read: true }], 0)).toBe(2);
  });
  it('counts the whole scoped inbox rather than the eight-row dropdown or forty-row preview', () => {
    expect(notificationBellCount(true, Array.from({ length: 45 }, () => ({ is_read: false })), 0)).toBe(45);
  });
  it('clears the indicator once all notices are read', () => {
    expect(notificationBellCount(true, [{ is_read: true }, { is_read: true }], 2)).toBe(0);
  });
  it('preserves the email-mode authoritative count', () => {
    expect(notificationBellCount(false, [{ is_read: false }], 12)).toBe(12);
  });
});