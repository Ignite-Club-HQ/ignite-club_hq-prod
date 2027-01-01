import { describe, expect, it } from 'vitest';
import { nextUpDate } from './nextUpDate';

const now = new Date('2026-12-03T13:00:00Z');
const event = { event_date: '2026-12-03T23:00:00Z', clubs: { time_zone: 'Australia/Adelaide' } };
describe('Next Up calendar dates', () => {
  it('always shows the actual calendar date even for tomorrow in the club zone', () => {
    const d = nextUpDate(event, now, 'en-AU');
    expect([d.weekday, d.day, d.month, d.relative, d.time]).toEqual(['FRI', '04', 'DEC', 'Tomorrow', '9:30 am']);
  });
  it('retains the calendar date for today', () => {
    const d = nextUpDate(event, new Date('2026-12-04T00:00:00Z'), 'en-AU');
    expect([d.day, d.relative]).toEqual(['04', 'Today']);
  });
  it.each([2,3,4,5,6,7])('shows a neutral relative label exactly %i calendar days away', days => {
    expect(nextUpDate({ event_date: `2026-12-${String(3+days).padStart(2,'0')}T23:00:00Z`, time_zone: 'UTC' }, now, 'en-AU').relative).toBe(`In ${days} days`);
  });
  it('does not add an indicator beyond seven days', () => {
    expect(nextUpDate({event_date:'2026-12-11T12:00:00Z',time_zone:'UTC'},now).relative).toBeNull();
  });
  it('uses event timezone before club timezone and honours the actual start time', () => {
    const d = nextUpDate({ ...event, time_zone:'America/Los_Angeles', start_time:'2026-12-04T03:00:00Z' },now,'en-US');
    expect([d.day,d.time,d.relative]).toEqual(['03','7:00 PM','Today']);
  });
  it('honours locale-specific time conventions', () => {
    expect(nextUpDate(event,now,'en-GB').time).toBe('9:30');
  });
  it('keeps date-only events and separate wall-clock times on their saved date', () => {
    const d=nextUpDate({event_date:'2026-12-04',start_time:'09:00',time_zone:'Australia/Adelaide'},now,'en-AU');
    expect([d.day,d.time,d.relative]).toEqual(['04','9:00 am','Tomorrow']);
  });
  it('shows the upcoming recurring occurrence instead of its past template date', () => {
    const d = nextUpDate({
      event_date: '2026-12-31T05:30:00Z',
      start_time: '2026-09-24T06:30:00Z',
      clubs: { time_zone: 'Australia/Adelaide' },
    }, new Date('2026-12-30T04:00:00Z'), 'en-AU');
    expect([d.weekday, d.day, d.month, d.time, d.relative]).toEqual(['THU', '31', 'DEC', '4:00 pm', 'Tomorrow']);
  });
  it('counts calendar days across daylight saving, not 24-hour intervals', () => {
    const d=nextUpDate({event_date:'2026-10-04T13:30:00Z',time_zone:'Australia/Adelaide'},new Date('2026-10-03T13:45:00Z'),'en-AU');
    expect([d.day,d.relative]).toEqual(['05','In 2 days']);
  });
});