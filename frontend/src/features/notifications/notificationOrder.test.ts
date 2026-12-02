import { describe, expect, it } from 'vitest';
import { groupNotificationsByRead, newestNotificationsFirst } from './notificationOrder';

const rows = [
  { id: 'unread-day-old', read: false, created_at: '2026-11-30T00:00:00Z' },
  { id: 'read-four-days-old', read: true, created_at: '2026-11-27T00:00:00Z' },
  { id: 'unread-minute-old', read: false, created_at: '2026-12-01T00:15:00Z' },
  { id: 'read-day-old', read: true, created_at: '2026-11-30T00:00:00Z' },
];

describe('notification display order', () => {
  it('groups unread before read, newest to oldest within each group', () => {
    const groups = groupNotificationsByRead(rows);
    expect(groups.unread.map(row => row.id)).toEqual(['unread-minute-old', 'unread-day-old']);
    expect(groups.read.map(row => row.id)).toEqual(['read-day-old', 'read-four-days-old']);
    expect([...groups.unread, ...groups.read].map(row => row.id)).toEqual([
      'unread-minute-old', 'unread-day-old', 'read-day-old', 'read-four-days-old',
    ]);
  });

  it('orders merged sources before a dropdown or history page is limited', () => {
    expect(newestNotificationsFirst(rows).slice(0, 1).map(row => row.id)).toEqual(['unread-minute-old']);
    expect(groupNotificationsByRead(rows).read.slice(0, 1).map(row => row.id)).toEqual(['read-day-old']);
  });

  it('does not change stored dates, read status, or the supplied array order', () => {
    const before = rows.map(row => ({ ...row }));
    groupNotificationsByRead(rows);
    expect(rows).toEqual(before);
  });

  it('keeps undated rows behind notifications with real dates', () => {
    expect(newestNotificationsFirst([{ created_at: 'invalid' }, { created_at: '2026-12-01T00:15:00Z' }])[0].created_at).toBe('2026-12-01T00:15:00Z');
  });
});