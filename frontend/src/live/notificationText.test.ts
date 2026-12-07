import { describe, expect, it } from 'vitest';
import { icpNotificationNotice, notificationCategory } from './notificationText';

describe('ICP notification presentation boundaries', () => {
  it.each(['message_chat', 'message_mention', 'message_reply'])('excludes the original message preview from %s notices', (kind) => {
    const body = icpNotificationNotice({ kind, body: 'Paul Cranwell · U10 Rockets\u001fprivate-message-test-content', club: 'team-1' });
    expect(body).not.toContain('private-message-test-content');
    expect(body).toContain('Paul Cranwell');
    expect(body).not.toContain('\u001f');
    expect(notificationCategory(kind)).toBe('message');
  });
  it('keeps ciphertext content out of encrypted DM notices', () => {
    expect(icpNotificationNotice({ kind: 'message_chat', club: 'dm-1', body: 'Paul\u001fNew encrypted message' })).not.toContain('encrypted');
  });
  it('does not expose an unresolved name reference or use the preview as a name', () => {
    expect(icpNotificationNotice({ kind: 'message_chat', body: 'pii-display-name:v1:authority:subject\u001fTest' })).not.toContain('pii-display-name:');
    expect(icpNotificationNotice({ kind: 'message_chat', body: 'Test' })).not.toContain('Test');
  });
  it('preserves notification identity and all original source fields', () => {
    const row = { kind: 'message_chat', body: 'Paul\u001fTest', club: 'dm-1', id: 'notification-1', read: false, created_at_ms: 123n };
    const before = { ...row };
    icpNotificationNotice(row);
    expect(row).toEqual(before);
  });
  it.each(['parent', 'player', 'team_admin', 'coach'])('preserves the assigned %s role without substituting membership', (role) => {
    const body = icpNotificationNotice({ kind: 'role_assigned', body: `You have been given the ${role} role` });
    expect(body).toContain(role.replace(/_/g, ' '));
    expect(body).not.toContain('member');
  });
  it('does not invent a role for membership-only notifications', () => {
    const body = icpNotificationNotice({ kind: 'role_assigned', body: 'You have been given the member role' });
    expect(body).not.toContain('member role');
    expect(body).not.toMatch(/parent|player|team admin/);
  });
  it.each([
    ['event_invite', 'event'], ['event_cancelled', 'event'], ['event_updated', 'event'], ['rsvp_update', 'event'], ['rsvp_updated', 'event'], ['event_note', 'event'],
    ['event_reminder', 'event'], ['duty_assigned', 'event'], ['duty_completed', 'event'], ['duty_reminder', 'event'],
    ['event_points_reminder', 'event'], ['pitch_board_substitution', 'event'], ['photo_prompt_reminder', 'media'],
    ['club_invite', 'membership'], ['team_invite', 'membership'], ['membership_removed', 'membership'],
    ['role_assigned', 'membership'], ['role_removed', 'membership'], ['join_request', 'membership'],
    ['join_request_approved', 'membership'], ['join_request_denied', 'membership'], ['join_request_declined', 'membership'],
    ['photo_uploaded', 'media'], ['photo_comment', 'media'], ['photo_reaction', 'media'], ['comment_reply', 'media'],
    ['club_news', 'news'], ['competition_broadcast', 'news'], ['reward_redeemed', 'reward'],
    ['payment_reminder', 'payment'], ['schedule_refresh', 'system'],
  ])('classifies %s without changing its stored payload', (kind, category) => {
    const row = { kind, body: 'Existing notice with amount 25 and date 2026-12-01' };
    expect(notificationCategory(kind)).toBe(category);
    expect(icpNotificationNotice(row)).toContain('25');
    expect(row.body).toContain('2026-12-01');
  });
  it.each(['event_invite', 'event_cancelled', 'event_updated', 'event_note', 'event_reminder', 'duty_assigned', 'duty_completed', 'duty_reminder', 'event_points_reminder'])('retains the stored event title for %s without inventing a date', (kind) => {
    const notice = icpNotificationNotice({ kind, body: 'U10 vs Rockets\u001fOriginal event notice' });
    expect(notice).toContain('U10 vs Rockets');
    expect(notice).not.toContain('\u001f');
    expect(notice).not.toMatch(/tomorrow|2026|9:00/);
  });
  it('leaves unknown kinds and user-written reminders unchanged', () => {
    const body = 'Please pay $25 by 2026-12-10';
    expect(icpNotificationNotice({ kind: 'payment_reminder', body })).toBe(body);
    expect(icpNotificationNotice({ kind: 'future_kind', body })).toBe(body);
  });
});