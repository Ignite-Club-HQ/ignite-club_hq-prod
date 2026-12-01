import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { matchesChatNotification, updateReadNotificationCaches } from './chatNotificationRead';

describe('chat notification read matching', () => {
  it.each(['message_chat', 'message_mention', 'message_reply', 'message_reaction'])('marks %s only for the opened conversation', kind => {
    expect(matchesChatNotification({ id: 'encrypted-alert', kind, club: 'dm-1' }, 'dm-1')).toBe(true);
    expect(matchesChatNotification({ id: 'other-alert', kind, club: 'dm-2' }, 'dm-1')).toBe(false);
  });
  it('supports related conversation IDs without marking non-message notices', () => {
    expect(matchesChatNotification({ id: 'a', kind: 'message_chat', related_id: ['dm-1'] }, 'dm-1')).toBe(true);
    expect(matchesChatNotification({ id: 'b', kind: 'event_invite', club: 'dm-1' }, 'dm-1')).toBe(false);
  });
  it('updates the bell and full notification list only for acknowledged IDs and the current account', () => {
    const client = new QueryClient();
    const rows = [{ id: 'opened', read: false }, { id: 'other', read: false }];
    client.setQueryData(['notifications', 'user-a', 'all'], rows);
    client.setQueryData(['recent-notifications', 'user-a', null], rows);
    client.setQueryData(['recent-notifications', 'user-b', null], rows);
    updateReadNotificationCaches(client, 'user-a', ['opened']);
    expect(client.getQueryData(['notifications', 'user-a', 'all'])).toEqual([{ id: 'opened', read: true, is_read: true }, rows[1]]);
    expect(client.getQueryData(['recent-notifications', 'user-a', null])).toEqual([{ id: 'opened', read: true, is_read: true }, rows[1]]);
    expect(client.getQueryData(['recent-notifications', 'user-b', null])).toEqual(rows);
  });
});