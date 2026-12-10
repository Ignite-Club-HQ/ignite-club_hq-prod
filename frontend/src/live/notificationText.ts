/** ICP-only presentation. Stored records and email/Supabase wording are untouched. */
export type NotificationCategory = 'message' | 'event' | 'membership' | 'media' | 'reward' | 'payment' | 'news' | 'system';

const categories: Record<string, NotificationCategory> = {
  message_chat: 'message', message_mention: 'message', message_reply: 'message',
  direct_message: 'message', team_message: 'message', club_message: 'message', group_message: 'message',
  broadcast: 'message', message_reaction: 'message', message_forwarded: 'message',
  event_invite: 'event', event_updated: 'event', event_cancelled: 'event', event_note: 'event',
  rsvp_update: 'event', rsvp_updated: 'event', event_reminder: 'event', event_view_reminder: 'event', event_points_reminder: 'event',
  duty_assigned: 'event', duty_completed: 'event', duty_reminder: 'event', pitch_board_substitution: 'event',
  club_invite: 'membership', team_invite: 'membership', membership_removed: 'membership',
  role_assigned: 'membership', role_removed: 'membership', join_request: 'membership',
  join_request_approved: 'membership', join_request_denied: 'membership', join_request_declined: 'membership',
  photo_uploaded: 'media', photo_comment: 'media', photo_reaction: 'media', comment_reply: 'media',
  comment_reaction: 'media', photo_prompt_reminder: 'media', reward_redeemed: 'reward',
  reward_claimed: 'reward', reward_unlocked: 'reward', reward_proximity: 'reward', points_awarded: 'reward',
  early_rsvp_points: 'reward', streak_progress: 'reward', streak_bonus: 'reward', leaderboard_update: 'reward',
  payment_reminder: 'payment', fee_payment_request: 'payment', payment_received: 'payment', payment_overdue: 'payment',
  club_news: 'news', competition_broadcast: 'news', schedule_refresh: 'system',
};

const fallbacks: Record<NotificationCategory, string> = {
  message: 'You have a new message', event: 'You have an event update', membership: 'Your membership has been updated',
  media: 'You have a gallery update', reward: 'You have a rewards update', payment: 'You have a payment update',
  news: 'You have a new announcement', system: 'You have a new update',
};

export function notificationCategory(kind: string): NotificationCategory {
  return categories[kind] ?? 'system';
}

export function icpNotificationNotice(row: { kind?: string; body: string; club?: string }): string {
  const kind = row.kind ?? '';
  const separator = row.body.indexOf('\u001f');
  const title = separator < 0 ? '' : row.body.slice(0, separator).trim();
  const text = separator < 0 ? row.body : row.body.slice(separator + 1);
  const category = notificationCategory(kind);

  if (['message_chat', 'message_mention', 'message_reply', 'message_reaction'].includes(kind)) {
    // The inbox is a notice, not the lock-screen/chat preview. Never include
    // message text (including encrypted-message markers) in this sentence.
    const split = title.indexOf(' · ');
    const rawSender = split < 0 ? title : title.slice(0, split);
    const context = split < 0 ? '' : title.slice(split + 3).trim();
    const sender = rawSender && rawSender !== 'New message' && !rawSender.startsWith('pii-') ? rawSender : 'Someone';
    if (kind === 'message_reaction') return `${sender} reacted to your message`;
    if (kind === 'message_reply') return `${sender} replied to your message`;
    if (kind === 'message_mention') return `${sender} mentioned you in ${context || (row.club === 'broadcast' ? 'a broadcast' : 'a chat')}`;
    if (row.club === 'broadcast') return 'New announcement from Ignite Support';
    return context ? `${sender} sent a message in ${context}` : `${sender} sent you a message`;
  }

  if (kind === 'role_assigned') {
    const role = /^You have been (?:given|assigned) the (.+) role[.!]?$/.exec(text)?.[1];
    if (role === 'member' || role === 'basic user' || role === 'basic_user') return 'Your club membership has been added';
    if (role) return `You have been assigned the ${role.replace(/_/g, ' ')} role`;
  }

  if ((kind === 'rsvp_update' || kind === 'rsvp_updated') && text === 'A member updated their RSVP') {
    return title ? `${title}: RSVP updated` : 'RSVP updated';
  }

  if (title && category === 'event') {
    switch (kind) {
      case 'event_invite': return `📅 New event: ${title}`;
      case 'event_cancelled': return `Event cancelled: ${title} has been cancelled`;
      // ICP doesn't store the changed-field list; don't invent what changed.
      case 'event_updated': return `📅 ${title} updated: event details changed`;
      case 'event_note':
        return text === 'A note has been added to the event' ? `A note has been added to ${title}` : `${title}: ${text}`;
      case 'event_reminder':
        return text === 'Please RSVP on behalf of your child'
          ? `Reminder: Please RSVP on behalf of your child for "${title}"`
          : `Reminder: Please RSVP for "${title}" happening soon!`;
      case 'duty_assigned': return `You have been assigned to a duty for ${title}`;
      case 'duty_completed':
        return text === 'An event duty has been completed' ? `A duty has been completed for ${title}` : `${title}: ${text}`;
      case 'duty_reminder': return `Reminder: You have a duty for "${title}" coming up`;
      case 'event_points_reminder': return `RSVP to "${title}" to earn points`;
    }
  }

  if (kind === 'join_request') return text.replace(' wants to join ', ' requested to join ');
  if (kind === 'join_request_approved') return text.replace(/ was approved[.!]?$/, ' has been approved!');
  if (kind === 'join_request_denied' || kind === 'join_request_declined') return text.replace(/ was declined[.!]?$/, ' has been denied.');
  if (kind === 'comment_reply') return text.replace('your gallery comment.', 'your comment');

  // Other kinds already carry the notice from their producer (including
  // user-written payment reminders). Preserve its facts rather than guessing
  // missing uploader names, reaction emojis, duty labels, dates or amounts.
  const notice = title ? `${title}: ${text}` : text;
  return !notice.trim() || notice.includes('pii-display-name:') ? fallbacks[category] : notice;
}
