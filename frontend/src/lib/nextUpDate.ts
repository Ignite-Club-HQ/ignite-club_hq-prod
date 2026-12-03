interface NextUpDateInput {
  event_date: string;
  start_time?: string | null;
  time_zone?: string | null;
  timezone?: string | null;
  clubs?: { time_zone?: string | null; timezone?: string | null } | null;
}

/** Calendar and relative dates share the event/club zone; absent settings retain the device zone. */
export function nextUpDate(event: NextUpDateInput, now = new Date(), locale?: string) {
  const timeZone = event.time_zone || event.timezone || event.clubs?.time_zone || event.clubs?.timezone || undefined;
  const clockOnly = event.start_time?.match(/^(\d{2}):(\d{2})(?::\d{2})?$/);
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(event.event_date);
  const timestamp = event.start_time && !clockOnly ? event.start_time : event.event_date;
  const date = new Date(dateOnly && (!event.start_time || clockOnly) ? `${event.event_date}T12:00:00Z` : timestamp);
  if (!Number.isFinite(date.getTime())) return { weekday: '—', day: '—', month: '—', fullDate: 'Date unavailable', time: '', relative: null, daysAway: null };
  // A date-only value is a calendar day, not UTC midnight. Keep that day intact.
  const calendarZone = dateOnly && (!event.start_time || clockOnly) ? 'UTC' : timeZone;
  const calendar = new Intl.DateTimeFormat(locale, { timeZone: calendarZone, weekday: 'short', day: '2-digit', month: 'short' });
  const parts = calendar.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value || '';
  const civilDay = (value: Date, zone?: string) => {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(value);
    const n = (type: string) => Number(p.find(item => item.type === type)?.value);
    return Date.UTC(n('year'), n('month') - 1, n('day'));
  };
  const daysAway = Math.round((civilDay(date, calendarZone) - civilDay(now, timeZone)) / 86400000);
  const relative = daysAway === 0 ? 'Today' : daysAway === 1 ? 'Tomorrow' : daysAway >= 2 && daysAway <= 7 ? `In ${daysAway} days` : null;
  const time = clockOnly
    ? new Intl.DateTimeFormat(locale, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' }).format(new Date(`2000-01-01T${clockOnly[1]}:${clockOnly[2]}:00Z`))
    : dateOnly && !event.start_time ? '' : new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' }).format(date);
  return { weekday: part('weekday').toLocaleUpperCase(locale), day: part('day'), month: part('month').toLocaleUpperCase(locale), fullDate: new Intl.DateTimeFormat(locale, { timeZone: calendarZone, dateStyle: 'full' }).format(date), time, relative, daysAway };
}