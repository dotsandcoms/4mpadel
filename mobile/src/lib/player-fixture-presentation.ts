import type { PlayerMatch } from './matches';

const fixtureUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function nativePlayerFixturePath(match: PlayerMatch): string | null {
  const { NativeEventId: event, NativeFixtureId: fixture, NativeFixtureKind: kind } = match.Info ?? {};
  if (!event || !/^[1-9]\d*$/.test(event) || !fixture || !fixtureUuid.test(fixture)
    || (kind !== 'league' && kind !== 'tournament')) return null;
  return `/events/${event}?tab=Draws&match=${fixture}`;
}

export function nativePlayerResultPath(match: PlayerMatch): string | null {
  const { NativeEventId: event, NativeResultId: result, NativeResultKind: kind, NativeResultFixtureId: fixture } = match.Info ?? {};
  // The event screen still uses a numeric Calendar ID. Keep larger IDs in the result sheet.
  if (!event || !/^[1-9]\d*$/.test(event) || !Number.isSafeInteger(Number(event))) return null;
  if (kind && fixture && fixtureUuid.test(fixture)) {
    return `/events/${event}?tab=${kind === 'team-league' ? 'Draws' : 'Results'}&match=${fixture}`;
  }
  return !kind && result && fixtureUuid.test(result) ? `/events/${event}?tab=Results&match=${result}` : null;
}

export function nativePlayerFixtureDate(match: PlayerMatch): Date | null {
  const { NativeFixtureKind: kind, Date: startsAt } = match.Info ?? {};
  if (!startsAt || (kind !== 'tournament' && kind !== 'league')) return null;
  const date = new Date(startsAt);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function nativePlayerFixtureLabel(match: PlayerMatch): string | null {
  if (match.Info?.NativeFixtureKind === 'league') return match.Info.NativeFixtureStatus === 'live' ? 'Team league fixture live' : 'Team league fixture';
  if (match.Info?.NativeFixtureKind === 'tournament') return match.Info.NativeFixtureStatus === 'live' ? 'Match live' : 'Scheduled match';
  return null;
}
