import { describe, expect, it } from 'vitest';
import { pushText } from '../../../supabase/functions/icp-dev-push-sender/authority';
import { normalizeRsvpReminderText } from '../../../supabase/functions/_shared/rsvpReminderText';
import { supabaseNotificationMessage } from '../features/notifications/notificationMessage';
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

describe('RSVP reminder wording across backend modes', () => {
  const title = 'Game vs "Opponent 5"';
  const expected = `Reminder: Please RSVP for "${title}"`;

  it.each([
    ['event_reminder', `${title}\u001fPlease RSVP for the event`],
    ['event_points_reminder', `${title}\u001fPlease RSVP for the game to earn points`],
    ['event_points_reminder', `${title}\u001fPlease RSVP for the event`],
    ['event_points_reminder', `RSVP to "${title}" to earn points`],
  ])('uses the email-mode sentence for %s in the inbox and native push', (kind, body) => {
    expect(icpNotificationNotice({ kind, body })).toBe(expected);
    expect(pushText(kind, body).body).toBe(expected);
  });

  it.each([
    ['event_reminder', `Please RSVP for "${title}" to earn your game points`],
    ['event_reminder', `Reminder: Please RSVP for "${title}" happening soon!`],
    ['event_reminder', expected],
    ['early_rsvp_points', `🎯 RSVP to "${title}" within the next 3 hours to earn 3 reward points!`],
  ])('uses the same sentence for email-mode %s in the inbox and push', (type, message) => {
    expect(supabaseNotificationMessage({ type, message, dedupe_key: null })).toBe(expected);
    expect(normalizeRsvpReminderText(type, message)).toBe(expected);
  });

  it('preserves who a parent is being asked to RSVP for', () => {
    const icpBody = `${title}\u001fPlease RSVP on behalf of your child`;
    const emailBody = `Reminder: Please RSVP on behalf of Alex Smith for "${title}"`;
    expect(icpNotificationNotice({ kind: 'event_reminder', body: icpBody }))
      .toBe(`Reminder: Please RSVP on behalf of your child for "${title}"`);
    expect(pushText('event_reminder', icpBody).body)
      .toBe(`Reminder: Please RSVP on behalf of your child for "${title}"`);
    expect(supabaseNotificationMessage({ type: 'event_reminder', message: emailBody, dedupe_key: null }))
      .toBe(emailBody);
  });

  it('preserves earned-point notices, other kinds, and RSVP copy with additional details', () => {
    const award = '🎯 Early bird bonus! You earned +5 Reward Points for RSVPing.';
    const sameWordsInNews = `RSVP to "${title}" to earn points`;
    const duty = 'Reminder: Duty team for Saturday — 9:00 am.';
    expect(normalizeRsvpReminderText('early_rsvp_points', award)).toBe(award);
    expect(normalizeRsvpReminderText('club_news', sameWordsInNews)).toBe(sameWordsInNews);
    expect(normalizeRsvpReminderText('event_reminder', duty)).toBe(duty);
  });

  it('does not expose a private title reference in the push body', () => {
    const notice = pushText('event_reminder', 'pii-display-name:subject\u001fPlease RSVP for the event');
    expect(notice).toEqual({ title: 'Event reminder', body: 'Reminder: Please RSVP for the event' });
  });
});
