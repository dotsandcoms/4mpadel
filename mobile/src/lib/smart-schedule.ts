import type { CompanionItem, CompanionSchedule } from './companion-schedule';
import type { WatchProfile } from './watch-profile';
import { makeCompanionSchedule } from './companion-schedule';
import { publishCompanionSchedule } from './companion';
import { EMPTY_HOME, fetchPendingPayments, fetchPlayer, fetchSchedule, type HomePlayer } from './home';
import { homeEventState } from './home-feed';
import { fetchHomeFixtures, type HomeFixture } from './home-fixtures';
import { companionFixture, drawMatchPath } from './home-draw-fixtures';
import { localPlayerCountryFlag, playerCountryFlag } from './player-hub';
import { fetchProFollows, fetchProSnapshot, selectProMatches, proRound, type ProTour } from './pro-padel';
import { loadProPortraits } from './pro-player-portraits';
import { supabase } from './supabase';

const hour = 3600000;

// A slow secondary service must not prevent schedule delivery.
async function optional<T>(request: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request.catch(() => fallback),
      new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), 5000); })]);
  } finally { clearTimeout(timer); }
}

type Player = { name: string; flag?: string; photo?: string; me?: boolean };
type SmartItem = Omit<CompanionItem, 'kind'> & { kind: CompanionItem['kind'] | 'ranking';
  fixture?: string; round?: string; teams?: Player[][]; oldCourt?: string; changedAt?: number;
  score?: { sets: number[][]; status: 'live' | 'final'; winner?: number; observed: number; freshUntil: number };
};
type Phone = Omit<CompanionSchedule, 'items'> & { items: SmartItem[] };
type Profile = { id: number | string; name: string; image_url?: string | null; nationality?: string | null };
type Entry = { id: string; player_one_id: number | null; player_two_id: number | null; player_one_name: string; player_two_name: string };
type Game = {
  id: string; status: string; entry_one_id: string | null; entry_two_id: string | null; winner_entry_id: string | null;
  draw_match_sets: { set_number: number; entry_one_games: number; entry_two_games: number }[];
};

// Keep credentials and expiring signed URLs out of the shared container.
function photo(raw?: string | null) {
  if (!raw || raw.length > 1536) return;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return;
    if ([...url.searchParams.keys()].some(key => /token|signature|secret|auth|credential|api[-_]?key/i.test(key))) return;
    return url.href;
  } catch { /* Initials are preferable to a broken photo. */ }
}

function exactId(value: number | string | null) {
  return (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d*$/.test(String(value)) ? String(value) : null;
}

export function drawTeams(game: Game, entries: Entry[], profiles: Profile[], owner?: number): Player[][] | undefined {
  const keys = [game.entry_one_id, game.entry_two_id];
  const teams = keys.map(key => entries.find(row => row.id === key));
  if (teams.some((entry, i) => keys[i] != null && !entry)) return;
  const ids = teams.flatMap(entry => entry ? [exactId(entry.player_one_id), exactId(entry.player_two_id)] : []);
  if (!owner || ids.filter(id => id === String(owner)).length !== 1) return;
  return teams.map(entry => !entry ? [{ name: 'TBC' }] : [0, 1].map(slot => {
    const id = exactId(slot ? entry.player_two_id : entry.player_one_id);
    const rows = id && ids.filter(other => other === id).length === 1 ? profiles.filter(p => exactId(p.id) === id) : [];
    const profile = rows.length === 1 ? rows[0] : undefined;
    return { name: (profile?.name || (slot ? entry.player_two_name : entry.player_one_name) || 'TBC').trim().slice(0, 80),
      flag: localPlayerCountryFlag(profile?.nationality), photo: photo(profile?.image_url), me: id === String(owner) };
  }));
}

async function loadDraws(items: SmartItem[], owner?: number) {
  const ids = items.flatMap(item => item.fixture ? [item.fixture] : []);
  if (!ids.length) return new Map<string, { game: Game; teams?: Player[][] }>();
  const games = await supabase.from('draw_matches')
    .select('id,status,entry_one_id,entry_two_id,winner_entry_id,draws!inner(status),draw_match_sets(set_number,entry_one_games,entry_two_games)')
    .in('id', ids).in('draws.status', ['published', 'in_progress', 'completed']);
  if (games.error) throw games.error;
  const rows: Game[] = games.data || [];
  const keys = [...new Set(rows.flatMap(row => [row.entry_one_id, row.entry_two_id]).filter(Boolean))];
  const entries = keys.length ? await supabase.from('draw_entries')
    .select('id,player_one_id,player_two_id,player_one_name,player_two_name').in('id', keys).eq('status', 'active') : null;
  if (entries?.error) throw entries.error;
  const pairs: Entry[] = entries?.data ?? [];
  const players = [...new Set(pairs.flatMap(row => [exactId(row.player_one_id), exactId(row.player_two_id)]).filter(Boolean))];
  const directory = players.length ? await supabase.from('players_public').select('id,name,image_url,nationality').in('id', players) : null;
  return new Map(rows.map(game => [game.id, { game, teams: drawTeams(game, pairs, directory?.data ?? [], owner) }]));
}

export function courtCall(f: HomeFixture, previous: SmartItem | undefined, now: number): SmartItem {
  const court = f.court || '', start = f.startsAt ? Date.parse(f.startsAt) : null;
  const moved = previous?.fixture === f.id && previous.court && court && previous.court !== court;
  return {
    id: 'draw-' + f.id, fixture: f.id, kind: 'match', title: f.eventName, round: f.draw?.round || undefined,
    venue: f.draw?.venue || '', court, startAt: start, expiresAt: start ? start + 3 * hour : now + 24 * hour,
    allDay: start == null, status: 'Scheduled match', path: f.draw ? drawMatchPath(f.draw) : '/events/' + f.eventId + '?tab=Matches',
    subtitle: [f.teamOne.join(' / '), f.teamTwo.join(' / ')].filter(Boolean).join(' vs '),
    oldCourt: moved ? previous.court : previous?.oldCourt, changedAt: moved ? now : previous?.changedAt,
  };
}

async function personal(fixtures: HomeFixture[], player: HomePlayer | null, previous: Phone | null, now: number) {
  const last = new Map(previous?.items.filter(item => item.fixture).map(item => [item.fixture, item]));
  const next = fixtures.slice(0, 10).map(f => courtCall(f, last.get(f.id), now));
  // The upcoming RPC drops a match at kick-off. Only retain a previously assigned
  // match if its published ID, membership and current scoring state still agree.
  const recent = [...last.values()].filter(item => item.startAt && item.startAt <= now && item.startAt > now - 6 * hour
    && !next.some(n => n.fixture === item.fixture)).slice(0, 4);
  const draws = await optional(loadDraws([...next, ...recent], player?.id), null);
  for (const item of next) {
    const published = draws?.get(item.fixture!);
    item.teams = published?.teams;
  }
  for (const item of recent) {
    const published = draws?.get(item.fixture!);
    if (!draws && (item.expiresAt ?? 0) > now) { next.push(item); continue; }
    if (!published?.teams) continue;
    const { game, teams } = published;
    // A scheduled start isn't proof of play. Keep looking up the assignment for
    // a bounded period even when no scorekeeper has started scoring yet.
    if (game.status === 'scheduled' || game.status === 'pending') {
      next.push({ ...item, teams, score: undefined, expiresAt: item.startAt! + 6 * hour });
      continue;
    }
    const final = game.status === 'completed';
    if (!final && game.status !== 'in_progress') continue;
    const sets = [...game.draw_match_sets].sort((a,b) => a.set_number - b.set_number)
      .map(set => [set.entry_one_games, set.entry_two_games])
      .filter(set => set.every(n => Number.isSafeInteger(n) && n >= 0));
    const winner = !game.winner_entry_id ? undefined : game.winner_entry_id === game.entry_one_id ? 0 : game.winner_entry_id === game.entry_two_id ? 1 : undefined;
    const unchanged = item.score && item.score.status === (final ? 'final' : 'live')
      && item.score.winner === winner && JSON.stringify(item.score.sets) === JSON.stringify(sets);
    const observed = unchanged && item.score ? item.score.observed : now;
    if (final && observed + hour <= now) continue;
    next.push({ ...item, teams, score: { sets, status: final ? 'final' : 'live', winner, observed, freshUntil: observed + 5 * 60000 },
      expiresAt: final ? observed + hour : item.startAt! + 6 * hour });
  }
  return next;
}

// Live Activities take priority over this lower-frequency, followed-player snapshot.
async function followed(owner: string, now: number, cached?: ProTour | null): Promise<SmartItem[]> {
  const follows = await fetchProFollows(owner);
  if (!follows.length) return [];
  const tour = cached ?? await fetchProSnapshot('tour');
  const observed = Date.parse(tour.updatedAt);
  const matches = selectProMatches(tour.matches, follows.map(f => f.player_id));
  const match = matches.find(m => ['live', 'ongoing'].includes(m.status) && now - observed < 30 * 60000)
    ?? matches.find(m => m.status === 'finished' && m.playedAt && Date.parse(m.playedAt) > now - 4 * hour && Date.parse(m.playedAt) <= now);
  if (!match || match.id <= 0 || observed > now + 60000 || match.teams.some(t => !t.length || t.length > 2)) return [];
  const ids = match.teams.flat().map(p => p.id);
  if (new Set(ids).size !== ids.length) return [];
  const photos = await loadProPortraits(ids).catch(() => []);
  const teams = match.teams.map(team => team.map(p => {
    const profile = photos.find(row => row.id === p.id);
    return { name: p.shortName || p.name, photo: photo(profile?.photoUrl), flag: playerCountryFlag(p.nationality) || playerCountryFlag(profile?.nationality) };
  }));
  const final = match.status === 'finished';
  const sets = match.score.filter(s => s.every(n => /^\d{1,2}$/.test(String(n)))).map(s => s.map(Number));
  return [{ id: 'pro-' + match.id, kind: 'match', title: match.tournamentName, subtitle: proRound(match), court: match.court || '',
    venue: '', path: '/pro/match/' + match.id, startAt: null, expiresAt: final ? Date.parse(match.playedAt!) + 4 * hour : observed + 30 * 60000,
    allDay: false, status: final ? 'Final' : 'Live', teams,
    score: { sets, observed, freshUntil: observed + 180000, status: final ? 'final' : 'live',
      winner: match.winner === 'team_1' ? 0 : match.winner === 'team_2' ? 1 : undefined } }];
}

export async function smartSchedule(snapshot: CompanionSchedule, fixtures: HomeFixture[], player: HomePlayer | null, previous: Phone | null, owner: string, tour?: ProTour | null): Promise<Phone> {
  const now = snapshot.updatedAt;
  const [matches, pro] = await Promise.all([
    personal(fixtures, player, previous, now),
    optional(followed(owner, now, tour), previous?.items.filter(item => item.id.startsWith('pro-') && (item.expiresAt ?? 0) > now) ?? []),
  ]);
  const items: SmartItem[] = [...matches, ...pro, ...snapshot.items.filter(item => item.kind === 'event')];
  if (player && /^#?[1-9]\d*$/.test(player.rank_label || '')) {
    const rank = Number(player.rank_label!.replace('#', ''));
    const id = 'ranking-' + player.id;
    const title = player.sapa_main_label || 'My ranking';
    const before = previous?.items.find(item => item.id === id && item.title === title);
    const delta = before ? Number(before.subtitle) - rank : 0;
    const changedAt = delta ? now : before?.changedAt && now < before.changedAt + 24 * hour ? before.changedAt : undefined;
    items.push({ id, kind: 'ranking', title, subtitle: String(rank), venue: '', court: '', startAt: null, changedAt,
      expiresAt: now + 24 * hour, allDay: false, path: '/profile',
      status: delta ? (delta > 0 ? 'Up ' : 'Down ') + Math.abs(delta) : changedAt && before ? before.status : 'Current ranking',
      teams: [[{ name: player.name || 'You', photo: photo(player.image_url), flag: localPlayerCountryFlag(player.nationality) }]] });
  }
  return { ...snapshot, items };
}

// A freshly completed draw may arrive before the competition archive catches
// up. Keep only confirmed winners and orient set scores from the owner's side.
function watchRecaps(stats: WatchProfile, phone: Phone) {
  const recent = phone.items.flatMap(item => {
    const { fixture, score, teams } = item;
    if (!fixture || score?.status !== 'final' || !teams || teams.length !== 2 ||
      (score.winner !== 0 && score.winner !== 1) || stats.results.some(row => row.fixture === fixture)) return [];
    const side = teams.findIndex(team => team.some(person => person.me));
    if (side < 0) return [];
    return [{ fixture, title: item.title.slice(0, 80), round: item.round, at: score.observed,
      won: side === score.winner, opponents: teams[1 - side].map(person => person.name).join(' & ').slice(0, 100),
      retired: false, summary: false,
      score: score.sets.slice(0, 5).map(set => set[side] + '–' + set[1 - side]).join('  ') }];
  });
  return [...recent, ...stats.results].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 5)
    .map(({ fixture: _fixture, ...result }) => result);
}

// Only supplement matches already in this account's Watch agenda. A name,
// court or start time can refer to several different draws on the same day.
export function watchScheduleJSON(snapshot: CompanionSchedule, phone: Phone, stats?: WatchProfile, player?: HomePlayer | null) {
  const ranking = phone.items.find(item => item.kind === 'ranking' && item.id === 'ranking-' + player?.id);
  const profile = snapshot.signedIn && stats && player ? {
    ...stats, results: watchRecaps(stats, phone), photo: photo(player.image_url),
    movement: ranking?.changedAt && ranking.title === stats.division ? ranking.status : undefined,
    movedAt: ranking?.changedAt,
  } : undefined;
  const draws = new Map(phone.items.filter(item => item.fixture && item.kind === 'match' && !item.score)
    .map(item => ['match-' + item.fixture, item]));
  const items = snapshot.items.map(item => {
    const draw = item.kind === 'match' && draws.get(item.id);
    if (!draw) return { ...item };
    const teams = draw.teams?.map(pair => pair.map(({ name, photo, flag, me }) => ({ name, photo, flag, me })));
    return { ...item, teams, round: draw.round, oldCourt: draw.oldCourt, changedAt: draw.changedAt };
  });
  // Leave room for the native session scope and JSON escaping. Preserve the
  // nearest match portraits first, even with long URLs or multibyte names.
  const encoder = new TextEncoder();
  const encode = () => JSON.stringify({ ...snapshot, items, profile });
  let json = encode();
  if (encoder.encode(json).length < 56000) return json;
  for (const item of items) delete item.imageUrl;
  json = encode();
  for (const item of [...items].reverse()) {
    if (encoder.encode(json).length < 56000) return json;
    if ('teams' in item && item.teams) {
      for (const player of item.teams.flat()) player.photo = undefined;
      json = encode();
    }
  }
  return encoder.encode(json).length < 56000 ? json : JSON.stringify(snapshot);
}

export async function refreshSchedule(id: string, email: string) {
  const started = Date.now();
  const [profile, schedule, pending] = await Promise.all([fetchPlayer(email, true), fetchSchedule(email, true), fetchPendingPayments(email, true)]);
  const fixtures = await fetchHomeFixtures(profile?.id);
  const player = profile ? { ...profile, winLoss: null } : null;
  const snapshot = makeCompanionSchedule({ ...EMPTY_HOME, player, pending,
    upcomingSchedule: schedule.upcoming.map(event => homeEventState(event, schedule.registrationByEvent, pending)),
    upcomingMatches: fixtures.map(companionFixture),
  }, started);
  await publishCompanionSchedule(id, snapshot, fixtures, player);
}
