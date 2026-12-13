export function rsvpReminderText(eventTitle: string, subject?: string): string {
  const forSubject = subject ? ` on behalf of ${subject}` : '';
  return `Reminder: Please RSVP${forSubject} for "${eventTitle}"`;
}

/** Older producers stored complete messages instead of a separate event title. */
export function normalizeRsvpReminderText(kind: string | undefined, message: string): string {
  if (kind === 'early_rsvp_points') {
    // The old reminder worker used the reward kind for this prompt as well as
    // actual awards. Match the prompt template so earned-point notices survive.
    const title = /^🎯 RSVP to "([\s\S]+)" within the next \d+ hours? to earn 3 .+!$/.exec(message)?.[1];
    return title ? rsvpReminderText(title) : message;
  }
  if (kind !== 'event_reminder' && kind !== 'event_points_reminder') return message;
  const title = /^RSVP to "([\s\S]+)" to earn points$/.exec(message)?.[1]
    ?? /^Please RSVP for "([\s\S]+)" to earn your game points$/.exec(message)?.[1]
    ?? /^Reminder: Please RSVP for "([\s\S]+)" happening soon!$/.exec(message)?.[1];
  if (title) return rsvpReminderText(title);
  if (message === 'Please RSVP for the game to earn points' || message === 'Please RSVP for the event') {
    return 'Reminder: Please RSVP for the event';
  }
  if (message === 'Please RSVP on behalf of your child') {
    return 'Reminder: Please RSVP on behalf of your child';
  }
  return message;
}

/** ICP event notices carry the title separately from their transport text. */
export function structuredRsvpReminderText(kind: string, title: string, message: string): string | undefined {
  if (!title || title.includes('pii-display-name:') || (kind !== 'event_reminder' && kind !== 'event_points_reminder')) return undefined;
  return rsvpReminderText(title, message === 'Please RSVP on behalf of your child' ? 'your child' : undefined);
}
