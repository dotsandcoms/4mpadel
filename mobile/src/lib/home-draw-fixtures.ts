import type { PlayerMatch } from './matches';
import type { HomeFixture } from './home-fixtures';

export type HomeDrawFixture = {
  eventId: string;
  eventName: string;
  divisionId: string;
  division: string;
  matchId: string;
  round: string | null;
  startsAt: string | null;
  court: string | null;
  venue: string | null;
  partner: string;
  opponents: string | null;
};

type Client = { rpc: (operation: 'get_my_draw_fixtures') => PromiseLike<{ data: unknown; error: { code: string } | null }> };
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
function isFixture(row: unknown): row is HomeDrawFixture {
  if (!row || typeof row !== 'object') return false;
  const f = row as HomeDrawFixture;
  return typeof f.eventId === 'string' && /^[1-9]\d*$/.test(f.eventId)
    && uuid.test(f.matchId) && uuid.test(f.divisionId)
    && [f.partner, f.eventName, f.division].every(value => typeof value === 'string' && value.trim())
    && [f.venue, f.opponents, f.round, f.court].every(value => value === null || typeof value === 'string')
    && (f.startsAt === null || (typeof f.startsAt === 'string' && Number.isFinite(Date.parse(f.startsAt))));
}

export function drawMatchPath(f: HomeDrawFixture) {
  return `/events/${f.eventId}?division=${f.divisionId}&match=${f.matchId}&tab=Draws&drawSource=native`;
}

export function drawMatchTime(startsAt: string | null) {
  if (!startsAt) return 'Time to be confirmed';
  const date = new Date(startsAt);
  const day = date.toLocaleDateString('en-GB', { timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short' });
  const clock = date.toLocaleTimeString('en-GB', { timeZone: 'Africa/Johannesburg', hour: '2-digit', minute: '2-digit', hour12: false });
  return `${day} · ${clock} SAST`;
}

// Membership comes from the authenticated session, including partner entries.
export async function fetchHomeDrawFixtures(client: Client) {
  const { data, error } = await client.rpc('get_my_draw_fixtures');
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error || !Array.isArray(data) || !data.every(isFixture)) throw new Error('Your tournament matches could not load.');
  return data;
}

export function companionDrawMatch(f: HomeDrawFixture): PlayerMatch {
  return {
    MatchId: f.matchId,
    Info: {
      NativeEventId: f.eventId, NativeFixtureId: f.matchId, NativeFixtureKind: 'tournament',
      EventName: f.eventName, Date: f.startsAt, Court: f.court, Venue: f.venue, EventUrl: drawMatchPath(f),
      Challenger: { Name: 'You & ' + f.partner }, Challenged: { Name: f.opponents || 'Opponents to be confirmed' },
    },
  };
}

/** A published fixture can precede a court booking or the confirmation of its time. */
export function companionFixture(f: HomeFixture): PlayerMatch {
  if (f.draw) return companionDrawMatch(f.draw);
  return {
    MatchId: f.id,
    Info: {
      NativeEventId: f.eventId, NativeFixtureId: f.id, NativeFixtureKind: 'tournament',
      EventName: f.eventName, Date: f.startsAt, Court: f.court,
      EventUrl: '/events/' + f.eventId + '?tab=Matches',
      Challenger: { Name: f.teamOne.join(' & ') }, Challenged: { Name: f.teamTwo.join(' & ') },
    },
  };
}
