import { Clock, MapPin } from 'lucide-react';
import { nextUpDate } from '@/lib/nextUpDate';
import { getMatchArrivalDate } from '@/lib/matchArrivalTime';
import { getEventDisplay } from '@/lib/eventDisplay';
import { getEventTypeLabel } from '@/lib/eventTypeLabel';

interface HeaderEvent {
  title: string; type: string; event_date: string; start_time?: string | null;
  opponent: string | null; is_cancelled: boolean; is_bye?: boolean; mini_league_id?: string | null;
  time_zone?: string | null; timezone?: string | null; arrival_minutes_before?: number | null;
  location_name: string | null; suburb: string | null; address: string | null;
  teams: { name: string; default_match_arrival_minutes?: number | null } | null;
  clubs: { name: string; time_zone?: string | null; timezone?: string | null };
}

export function NextUpEventHeader({ event }: { event: HeaderEvent }) {
  const date = nextUpDate(event);
  const display = getEventDisplay(event);
  const title = event.type === 'training' || (!event.opponent && !event.is_bye && !display.titleLed)
    ? display.secondary || display.primary : display.primary;
  const type = event.type === 'game' ? 'Match' : getEventTypeLabel(event.type, { miniLeagueId: event.mini_league_id });
  const venue = event.location_name || event.suburb || event.address?.split(',')[0];
  const arrival = !event.is_bye ? getMatchArrivalDate(event) : null;
  const arrivalTime = arrival ? nextUpDate({ ...event, event_date: arrival.toISOString(), start_time: arrival.toISOString() }).time : null;
  return <div className="shrink-0 space-y-2.5">
    <div className="grid grid-cols-[52px_minmax(0,1fr)] items-start gap-3">
      <div aria-label={date.fullDate} className="flex h-[4.75rem] flex-col items-center justify-center rounded-md bg-primary/5 text-foreground">
        <span className="text-[10px] font-semibold leading-4 text-muted-foreground">{date.weekday}</span>
        <span className="text-[28px] font-semibold leading-8 tabular-nums">{date.day}</span>
        <span className="text-[10px] font-semibold leading-4 text-muted-foreground">{date.month}</span>
      </div>
      <div className="min-w-0 space-y-1">
        <div className="flex h-8 items-start justify-between gap-2">
          <p title={event.teams?.name ? `${event.teams.name} · ${type}` : type} className="min-w-0 line-clamp-2 break-words text-[0.6875rem] font-medium leading-4 text-muted-foreground">{event.teams?.name ? `${event.teams.name} · ` : ''}{type}</p>
          {event.is_cancelled ? <span className="shrink-0 text-[10px] font-medium text-rsvp-declined">Cancelled</span>
            : date.relative && <span className={`shrink-0 text-[10px] font-medium leading-4 ${date.daysAway !== null && date.daysAway <= 1 ? 'text-rsvp-going' : 'text-muted-foreground'}`}>{date.relative}</span>}
        </div>
        <h3 title={title} className={`h-12 line-clamp-2 break-words text-lg font-semibold leading-6 text-foreground ${event.is_cancelled ? 'line-through' : ''}`}>{title}</h3>
        <div className="h-9 overflow-hidden">
        {date.time && <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium text-foreground">
          <Clock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /><span>{date.time}</span>
          {arrivalTime && <span className="text-[11px] font-normal text-muted-foreground">· Arrive {arrivalTime}</span>}
        </div>}
        </div>
      </div>
    </div>
    <div className="h-10">
      {venue && <div className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
        <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span title={venue} className="min-w-0 line-clamp-2 break-words">{venue}</span>
      </div>}
    </div>
  </div>;
}