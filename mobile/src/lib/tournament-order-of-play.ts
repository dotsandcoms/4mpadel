import type { DrawMatch } from './tournament-draw';

export type OrderOfPlayMatch = { divisionId: string; division: string; round: string; match: DrawMatch };
export type OrderOfPlayBooking = OrderOfPlayMatch & { day: string; court: string; startsAt: number };

const timeZone = 'Africa/Johannesburg';
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
const dayLabel = new Intl.DateTimeFormat('en-ZA', { timeZone, weekday: 'short', day: 'numeric', month: 'short' });
const searchKey = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function orderOfPlayDay(date: Date): string {
  const parts = dayKey.formatToParts(date);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
}

export function orderOfPlayDayLabel(day: string): string {
  return dayLabel.format(new Date(`${day}T12:00:00+02:00`));
}

export function orderOfPlayBookings(items: OrderOfPlayMatch[]): OrderOfPlayBooking[] {
  return items.flatMap(item => {
    const startsAt = Date.parse(item.match.start ?? '');
    if (!Number.isFinite(startsAt) || ['Cancelled', 'Bye'].includes(item.match.status)) return [];
    return [{ ...item, startsAt, day: orderOfPlayDay(new Date(startsAt)), court: item.match.court?.trim() || 'Court to be confirmed' }];
  }).sort((a, b) => a.startsAt - b.startsAt || a.match.id.localeCompare(b.match.id));
}

export function orderOfPlayCourts(bookings: OrderOfPlayBooking[], day: string, division: string, search: string) {
  const courts = new Map<string, OrderOfPlayBooking[]>();
  const terms = searchKey(search).split(/\s+/).filter(Boolean);
  for (const booking of bookings) {
    if (day && booking.day !== day || division && booking.divisionId !== division) continue;
    const players = [...booking.match.one.players, ...booking.match.two.players];
    if (terms.length && !players.some(player => terms.every(term => searchKey(player.name).includes(term)))) continue;
    const court = courts.get(booking.court) ?? [];
    court.push(booking);
    courts.set(booking.court, court);
  }
  return [...courts.entries()].sort(([a], [b]) => a.localeCompare(b, 'en-ZA', { numeric: true }));
}
