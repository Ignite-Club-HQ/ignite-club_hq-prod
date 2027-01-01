export interface HomeEventTiming {
  event_date: string;
  start_time?: string | null;
  time_zone?: string | null;
  timezone?: string | null;
  clubs?: { name?: string; time_zone?: string | null; timezone?: string | null } | null;
}

export function getNextUpTimeZone(event: HomeEventTiming) {
  return event.time_zone || event.timezone || event.clubs?.time_zone || event.clubs?.timezone || undefined;
}

export function getLocalDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function getEventLocalDateKey(dateStr: string, timeZone?: string) {
  const hasTimeComponent =
    dateStr.includes("T") ||
    /\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(dateStr);
  if (hasTimeComponent) {
    const parsed = new Date(dateStr);
    if (!Number.isNaN(parsed.getTime())) {
      if (!timeZone) return getLocalDateKey(parsed);
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      }).formatToParts(parsed);
      const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)?.value;
      return `${part("year")}-${part("month")}-${part("day")}`;
    }
  }
  return dateStr.slice(0, 10);
}

export function getEventStartMs(event: HomeEventTiming) {
  const eventDateHasTime =
    !!event.event_date &&
    /\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(event.event_date);

  if (event.start_time) {
    const isFullTimestamp =
      /\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(event.start_time);
    if (isFullTimestamp) {
      if (eventDateHasTime) {
        // Recurring rows can still carry their template's full start timestamp.
        const zone = getNextUpTimeZone(event);
        const eventLocal = getEventLocalDateKey(event.event_date, zone);
        const startLocal = getEventLocalDateKey(event.start_time, zone);
        if (eventLocal !== startLocal) {
          const eventDate = new Date(event.event_date);
          return Number.isNaN(eventDate.getTime())
            ? Number.NaN
            : eventDate.getTime();
        }
      }
      return new Date(event.start_time).getTime();
    }
    return new Date(
      `${getEventLocalDateKey(event.event_date)}T${event.start_time}`,
    ).getTime();
  }

  const parsed = new Date(event.event_date);
  return Number.isNaN(parsed.getTime()) ? Number.NaN : parsed.getTime();
}

/** Calendar and relative dates share the event/club zone; absent settings retain the device zone. */
export function nextUpDate(event: HomeEventTiming, now = new Date(), locale?: string) {
  const timeZone = getNextUpTimeZone(event);
  const clockOnly = event.start_time?.match(/^(\d{2}):(\d{2})(?::\d{2})?$/);
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(event.event_date);
  const date = dateOnly && (!event.start_time || clockOnly)
    ? new Date(`${event.event_date}T12:00:00Z`)
    : clockOnly ? new Date(event.event_date) : new Date(getEventStartMs(event));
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