import { feedEventPhoto, feedMatchResult, feedScheduleLabel, feedScores, type FeedItem } from './following-feed';
import { pathFromNotificationData } from './notification-routing';
import { isProFinal, type ProMatch, type ProTournament } from './pro-padel';
import type { PlayerNotification } from './notification-centre';
import { parseMatchDate, type PlayerMatch } from './matches';
import type { HomeFixture } from './home-fixtures';
import { tourSource } from './home-feed';

export type HomeFilter = 'for-you' | 'following' | 'premier';
export type HomeUpdate = {
  id: string;
  version: string;
  kind: 'result' | 'draw' | 'schedule' | 'entries' | 'match-change';
  title: string;
  detail: string;
  reason: string;
  at: number;
  path: string;
  result?: string;
  event?: string;
  group?: string;
  photo?: string | null;
  following?: boolean;
  premier?: boolean;
  final?: boolean;
  expiresAt?: number;
};
export type HomeUpdateCard = { key: string; updates: HomeUpdate[]; newCount: number };
export type ClubEntryOpening = {
  id: number;
  event_name: string | null;
  venue: string | null;
  registration_opens_at: string;
  registration_closes_at: string | null;
  photo: string | null;
};

const DAY = 86400000;
const eventRoute = /^\/events\/([1-9]\d*)(?:\?|$)/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const string = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const namedGroup = (source: string, event: string, at: number) =>
  event && Number.isFinite(at) ? `${source}:${new Date(at).getUTCFullYear()}:${event.normalize('NFC').trim().toLowerCase()}` : undefined;
const scoreLine = (scores: readonly (readonly (number | string | null)[])[], winner?: number | null) =>
  scores.filter(set => set[0] != null && set[1] != null).map(set => winner === 1 ? `${set[1]}–${set[0]}` : `${set[0]}–${set[1]}`).join('  ');
const matchDate = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function eventTab(path: string, tab: 'Draws' | 'Results') {
  if (!eventRoute.test(path)) return path;
  const [event, query] = path.split('?');
  const params = new URLSearchParams(query);
  params.set('tab', tab);
  return `${event}?${params}`;
}

export function followingHomeUpdate(item: FeedItem): HomeUpdate | null {
  const eventId = eventRoute.exec(item.path)?.[1];
  const event = string(item.payload.event_name);
  const round = string(item.payload.round);
  const at = Date.parse(item.occurredAt);
  const base = { id: item.id, at, title: item.title, detail: event || item.body, event, path: item.path,
    version: `${item.id}:${item.occurredAt}`, photo: feedEventPhoto(item) || item.photo,
    following: true, premier: item.path.startsWith('/pro/match/') };
  if (item.kind === 'result') {
    const result = item.path === '/match-result' ? feedMatchResult(item) : undefined;
    if (item.path === '/match-result' && !result) return null;
    const score = feedScores(item);
    const scores = score ? scoreLine(score.scores, score.winner) : '';
    const winner = score?.winner != null ? score.teams[score.winner] : '';
    const final = /^(?:grand )?finals?$/i.test(round);
    const legacyEvent = string(item.payload.tournament_id) || event;
    const verb = item.payload.result_type === 'walkover' ? 'advance by walkover' :
      /semi.?final/i.test(round) ? 'win the semifinal' : final ? 'win the final' : 'win';
    return { ...base, kind: 'result', result: result || undefined,
      id: base.premier ? item.path : base.id,
      version: `${base.version}:${JSON.stringify([score?.winner, score?.scores])}`, final,
      title: winner ? `${winner.replaceAll(' / ', ' & ')} ${verb}` : item.title,
      detail: [event, round, scores].filter(Boolean).join(' · ') || item.body,
      reason: 'Player you follow',
      group: eventId ? `event:${eventId}` : base.premier ? namedGroup('premier', event, at)
        : result ? namedGroup('rankedin', legacyEvent, at) : undefined,
      path: eventTab(item.path, 'Results') };
  }
  if (item.kind === 'match_schedule') {
    const changed = ['time', 'court', 'time_and_court'].includes(string(item.payload.schedule_update));
    const scheduledAt = Date.parse(string(item.payload.scheduled_at));
    return { ...base, kind: 'schedule', reason: 'Player you follow',
      title: changed ? feedScheduleLabel(item).toLowerCase().replace(/^./, c => c.toUpperCase()) : 'Match scheduled',
      detail: [Number.isFinite(scheduledAt) ? matchDate.format(scheduledAt) : '', string(item.payload.court), event || item.title]
        .filter(Boolean).join(' · '),
      expiresAt: Number.isFinite(scheduledAt) ? scheduledAt : undefined,
      path: eventTab(item.path, 'Draws') };
  }
  if (item.kind === 'tournament') {
    const type = item.payload.update_type;
    const common = { ...base, title: event || item.title, reason: 'Tournament you follow' };
    if (type === 'draw' || type === 'schedule') return { ...common, kind: type,
      detail: [type === 'draw' ? 'Draw published' : 'Schedule published', string(item.payload.division_name)].filter(Boolean).join(' · '),
      path: eventTab(item.path, 'Draws') };
    if (type === 'registration_open' && eventId) return { ...common, id: `entries:${eventId}`, version: `entries:${eventId}:${at}`, kind: 'entries',
      detail: 'Entries opened',
      path: `/events/register?id=${eventId}` };
  }
  return null;
}

export function clubHomeUpdate(event: ClubEntryOpening): HomeUpdate {
  return {
    id: `entries:${event.id}`, version: `entries:${event.id}:${Date.parse(event.registration_opens_at)}`, kind: 'entries', title: event.event_name || 'Tournament',
    detail: ['Entries opened', event.venue].filter(Boolean).join(' · '),
    reason: 'Club you follow', following: true, at: Date.parse(event.registration_opens_at),
    path: `/events/register?id=${event.id}`, photo: event.photo,
  };
}

export function premierHomeUpdate(match: ProMatch, event?: ProTournament): HomeUpdate | null {
  if (match.status !== 'finished' || !match.score.length || !match.playedAt || (event && tourSource(event) === 'FIP')) return null;
  const at = Date.parse(match.playedAt);
  const final = isProFinal(match);
  const path = `/pro/match/${match.id}`;
  const winners = match.winner ? match.teams[match.winner === 'team_1' ? 0 : 1].map(player => player.shortName || player.name).join(' & ') : '';
  return { id: path, version: `${path}:${JSON.stringify([match.winner, match.score])}`, kind: 'result', title: winners ? `${winners} win${final ? ' the final' : ''}` : 'Match result',
    detail: [match.tournamentName, scoreLine(match.score, match.winner === 'team_2' ? 1 : 0)].filter(Boolean).join(' · '),
    reason: 'Premier Padel', event: match.tournamentName, at, path, premier: true, final, photo: event?.photoUrl,
    group: namedGroup('premier', match.tournamentName, at) };
}

export function ownMatchUpdate(notification: PlayerNotification): HomeUpdate | null {
  if (notification.type !== 'schedule_changed' || notification.read_at) return null;
  const path = pathFromNotificationData({ path: notification.path });
  if (!path || !new URLSearchParams(path.split('?')[1]).has('match')) return null;
  return { id: notification.id, version: notification.id, kind: 'match-change', title: notification.title || 'Match schedule changed',
    detail: notification.body, reason: 'Your match', at: Date.parse(notification.created_at), path: eventTab(path, 'Draws') };
}

export function nextHomeFixture(fixtures: HomeFixture[], now: number, rankedIn: PlayerMatch[] = [],
  profile?: { name?: string | null; rankedin_id?: string | null } | null) {
  const fixture = fixtures.find(item => item.status === 'scheduled' && Date.parse(item.startsAt) >= now);
  const fixtureTime = fixture ? Date.parse(fixture.startsAt) : Infinity;
  // Native fixtures take priority for the same scheduled time.
  const fallback = rankedIn.map(match => ({ match, time: parseMatchDate(match.Info?.Date).getTime() }))
    .filter(row => row.time >= now && row.time < fixtureTime).sort((a, b) => a.time - b.time)[0];
  if (fallback?.match.Info) {
    const info = fallback.match.Info;
    const one = [info.Challenger, info.Challenger1], two = [info.Challenged, info.Challenged1];
    const isSelf = (player: typeof info.Challenger) => !!player && (
      !!profile?.rankedin_id && String(player.RankedinId) === String(profile.rankedin_id)
      || !!profile?.name && player.Name?.trim().toLowerCase() === profile.name.trim().toLowerCase());
    const opponents = (two.some(isSelf) ? one : two).map(player => player?.Name).filter(Boolean);
    const date = matchDate.format(fallback.time);
    return { title: info.EventName || 'Tournament match', path: '/match-result',
      detail: [date, info.Court, opponents.length ? `vs ${opponents.join(' & ')}` : 'Opponent to be confirmed'].filter(Boolean).join(' · '),
      match: JSON.stringify({ Info: { EventName: info.EventName, Date: date, Court: info.Court,
        Venue: info.Venue, Challenger: info.Challenger, Challenger1: info.Challenger1,
        Challenged: info.Challenged, Challenged1: info.Challenged1 } }) };
  }
  if (!fixture) return null;
  const opponents = fixture.playerTeam === 1 ? fixture.teamTwo : fixture.teamOne;
  const path = uuid.test(fixture.id)
    ? `/events/${fixture.eventId}?tab=Draws&match=${fixture.id}` : `/events/${fixture.eventId}`;
  return { title: fixture.eventName,
    detail: [matchDate.format(fixtureTime), fixture.court, opponents.length ? `vs ${opponents.join(' & ')}` : 'Opponent to be confirmed'].filter(Boolean).join(' · '), path };
}

export function mergeHomeUpdates(personal: HomeUpdate[], premier: HomeUpdate[], clubs: HomeUpdate[]) {
  const updates = new Map<string, HomeUpdate>();
  for (const update of [...premier, ...clubs, ...personal]) {
    if (!Number.isFinite(update.at) || !update.at) continue;
    const key = update.id;
    const previous = updates.get(key);
    if (previous && update.premier) {
      updates.set(key, { ...previous, following: update.following, reason: update.reason });
    } else if (!previous || update.at >= previous.at) {
      updates.set(key, update);
    }
  }
  return [...updates.values()].sort(byDate);
}

const byDate = (a: HomeUpdate, b: HomeUpdate) => b.at - a.at || a.id.localeCompare(b.id);
export const matchesHomeFilter = (update: HomeUpdate, filter: HomeFilter) =>
  update.kind !== 'match-change' && (filter === 'for-you' || (filter === 'premier' ? update.premier : update.following));

export function groupHomeUpdates(updates: HomeUpdate[], filter: HomeFilter, seen: ReadonlySet<string>, cutoff: number, now: number) {
  const rows = updates.filter(update => matchesHomeFilter(update, filter) && update.at <= now);
  const canPromote = (update: HomeUpdate) => update.expiresAt == null || update.expiresAt > now;
  const isNew = (update: HomeUpdate) => update.at > cutoff && !seen.has(update.version);
  const isPriority = (update: HomeUpdate) => !!(update.following || update.final || filter === 'premier');
  const hasFollowedUpdates = rows.some(update => update.following && isNew(update));
  const promotes = (update: HomeUpdate) => canPromote(update) && isPriority(update) && (filter !== 'for-you' || hasFollowedUpdates || !update.premier);
  const fresh = rows.filter(update => isNew(update) && promotes(update));
  const priority = (update: HomeUpdate) => update.following ? 0 : update.final ? 1 : 2;
  fresh.sort((a, b) => priority(a) - priority(b) || byDate(a, b));
  const major = fresh.findIndex(update => update.final && !update.following);
  if (major > 2) fresh.splice(2, 0, ...fresh.splice(major, 1));
  const groupKey = (update: HomeUpdate) => update.kind === 'result' ? update.group || update.id : update.id;
  const groups = new Map<string, HomeUpdate[]>();
  rows.forEach(update => {
    const key = groupKey(update);
    const group = groups.get(key) || [];
    group.push(update);
    groups.set(key, group);
  });
  const cards = (items: HomeUpdate[], countNew: boolean) => [...new Set(items.map(groupKey))].map(key => {
    const group = groups.get(key)!.sort(byDate);
    const newIds = new Set(countNew ? group.filter(update => isNew(update) && promotes(update)).map(update => update.version) : []);
    const updates = [...group.filter(update => newIds.has(update.version)), ...group.filter(update => !newIds.has(update.version))];
    return { key, updates, newCount: newIds.size };
  });
  const newCards = cards(fresh, true);
  const used = new Set(newCards.map(card => card.key));
  const recent = cards(rows.filter(update => !used.has(groupKey(update))).sort(byDate), false);
  return { fresh: newCards, recent };
}
