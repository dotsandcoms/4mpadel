import { americanoSitOuts, americanoStandings, quickAmericanoRoundLimit } from './americano-core';
import {
  fetchAmericanoHost, listQuickAmericanos, maxAmericanoPlayers, quickAmericanoId, readQuickAmericano,
  saveAmericanoScore, searchAmericanoPlayers, startQuickAmericano, type GamePlayer, type QuickAmericano,
} from './quick-americano';
import { supabase } from './supabase';
import { localPlayerCountryFlag } from './player-hub';

type Input = {
  action: 'home' | 'find' | 'start' | 'open' | 'score';
  id: string; name: string; players: GamePlayer[]; points: number; courts: number; rounds: number;
  round: number; match: string; version: number; first: number;
};
const integer = (n: number, max: number) => Number.isInteger(n) && n >= 1 && n <= max;
const clean = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 80) : '';
const image = (value?: string | null) => value && /^https:\/\/[^/?#@]+\/[^?#]*$/i.test(value) && value.length <= 512 ? value : undefined;
const identity = (p: GamePlayer) => ({ key: p.key, name: p.name, profileId: p.profileId, club: p.club,
  image: image(p.image), flag: localPlayerCountryFlag(p.nationality) });

async function current(owner: string) {
  const { data: { session }, error } = await supabase.auth.getSession();
  return !error && !!session && !session.user.is_anonymous && session.user.id === owner;
}

// Only one round crosses WatchConnectivity, even for a 64-player draw.
// Permissions and the fixture version come from the same game read as iPhone.
export function watchRound(game: QuickAmericano, requested?: number) {
  const ordered = [...game.fixtures].sort((a, b) => a.round - b.round || a.wave - b.wave || a.court - b.court);
  const remaining = ordered.filter(f => !f.score);
  const round = requested && integer(requested, game.rounds) ? requested : remaining[0]?.round ?? game.rounds;
  const matches = game.fixtures.filter(f => f.round === round);
  const average = game.players.length % 4 !== 0;
  const standings = americanoStandings(game, { rankByAverage: average });
  const slots = new Map(game.players.map(player => [player.id, player]));
  // Only the server's linked slot identifies the viewer. A host may be
  // organising without playing, and a resting round must never invent a pair.
  const me = game.my_slot == null ? undefined : String(game.my_slot);
  const personal = me && slots.has(me) ? ordered.filter(f => [...f.one, ...f.two].includes(me)) : [];
  const next = personal.find(f => !f.score);
  const previous = personal.filter(f => f.score).at(-1);
  const rotation = me && next ? {
    id: String(next.id), round: next.round, court: next.court, wave: next.wave,
    partner: (next.one.includes(me) ? next.one : next.two).find(id => id !== me),
    opponents: next.one.includes(me) ? next.two : next.one,
    resting: !personal.some(f => f.round === remaining[0]?.round),
  } : undefined;
  const recap = me && previous?.score ? {
    round: previous.round, earned: previous.score[previous.one.includes(me) ? 0 : 1],
    against: previous.score[previous.one.includes(me) ? 1 : 0],
  } : undefined;
  const players = standings.map(p => {
    const slot = slots.get(p.id);
    return { id: String(p.id), name: p.name, position: p.position, points: p.points, played: p.played,
      average: p.averagePoints, image: image(slot?.image_url), flag: localPlayerCountryFlag(slot?.nationality) };
  });
  const data = {
    id: game.id, name: game.name, round, rounds: game.rounds, points: game.points,
    left: remaining.length, total: game.fixtures.length, average, players, rotation, recap,
    activeRound: remaining[0]?.round, mySlot: personal.length ? me : undefined,
    resting: americanoSitOuts(game.players, matches).map(p => String(p.id)),
    matches: matches.map(f => ({
      id: String(f.id), court: f.court, wave: f.wave, version: f.version, score: f.score,
      one: f.one.map(String), two: f.two.map(String),
      editable: game.host || (!f.score && game.my_slot != null && [...f.one, ...f.two].includes(game.my_slot)),
    })),
  };
  // Drop optional artwork before the paired-device message approaches its size limit.
  if (new TextEncoder().encode(JSON.stringify(data)).length > 52000) players.forEach(p => { p.image = undefined; });
  return data;
}

async function roster(input: GamePlayer[]) {
  if (!Array.isArray(input) || input.length < 4 || input.length > maxAmericanoPlayers) return;
  const ids = input.flatMap(p => p.profileId == null ? [] : [p.profileId]);
  if (ids.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length) return;
  const profiles = ids.length ? await supabase.from('players_public').select('id,name,image_url,nationality').in('id', ids) : null;
  if (profiles?.error) throw profiles.error;
  const players = input.map((p, index) => {
    const id = p.profileId;
    const profile = id == null ? undefined : profiles?.data?.find(row => String(row.id) === String(id));
    const name = id == null ? clean(p.name) : clean(profile?.name);
    return { name, profileId: id ?? undefined, key: id == null ? 'guest-' + index : 'player-' + id,
      nationality: profile?.nationality, image: profile?.image_url };
  });
  const guests = players.filter(p => !p.profileId).map(p => p.name.toLowerCase());
  if (players.some(p => !p.name) || new Set(guests).size !== guests.length) return;
  return players;
}

// Older game responses only expose the slot number. Keep the last verified
// Watch setup for this session, indexed by the same 1-based slots as the draw.
let setup: { owner: string; id: string; players: GamePlayer[] } | undefined;
async function roundForWatch(owner: string, game: QuickAmericano, signal: AbortSignal, round?: number) {
  const roster = setup?.owner === owner && setup.id === game.id && game.host ? setup.players : undefined;
  const ids = game.players.flatMap(p => p.profile_id && !p.nationality ? [p.profile_id] : []);
  const profiles = new Map<string, { nationality?: string | null; image_url?: string | null }>();
  if (ids.length) {
    try {
      const result = await supabase.from('players_public').select('id,image_url,nationality').in('id', ids).abortSignal(signal);
      for (const row of result.data ?? []) profiles.set(String(row.id), row);
    } catch { /* A directory failure must not block scoring. */ }
  }
  const players = game.players.map(slot => {
    if (slot.profile_id) {
      const profile = profiles.get(String(slot.profile_id));
      return { ...slot, nationality: slot.nationality ?? profile?.nationality, image_url: slot.image_url ?? profile?.image_url };
    }
    const selected = roster?.[Number(slot.id) - 1];
    if (slot.profile_id === null || !selected?.profileId || selected.name !== slot.name ||
      (slot.image_url && slot.image_url !== selected.image)) return slot;
    return { ...slot, nationality: slot.nationality ?? selected.nationality, image_url: slot.image_url ?? selected.image };
  });
  return watchRound({ ...game, players }, round);
}

export async function watchGameRequest(owner: string, input: Input) {
  const signIn = { error: 'Sign in to 4M on iPhone and refresh.' };
  if (!await current(owner)) return signIn;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    if (input.action === 'home') {
      const [host, list] = await Promise.all([
        fetchAmericanoHost(controller.signal).catch(() => null), listQuickAmericanos(controller.signal),
      ]);
      return { host: host?.player ? identity(host.player) : undefined,
        games: list.slice(0, 20).map(({ id, name, players, host }) => ({ id, name, players, host })) };
    }
    if (input.action === 'find') {
      const query = clean(input.name);
      if (query.length < 2) return { error: 'Enter at least two letters.' };
      return { results: (await searchAmericanoPlayers(query, controller.signal)).map(identity) };
    }
    if (!['start', 'open', 'score'].includes(input.action) || !quickAmericanoId.test(input.id)) return { error: 'Choose a game again.' };
    if (input.action === 'start') {
      const players = await roster(input.players);
      const name = clean(input.name);
      if (!players || !name || !integer(input.points, 99) || !integer(input.courts, Math.floor(players.length / 4))
        || !integer(input.rounds, quickAmericanoRoundLimit(players.length))) return { error: 'Check the players and game settings.' };
      if (controller.signal.aborted || !await current(owner)) return signIn;
      await startQuickAmericano({ id: input.id, name, players, points: input.points, courts: input.courts, rounds: input.rounds, clubId: '' });
      setup = { owner, id: input.id, players };
    }
    const game = await readQuickAmericano(input.id, controller.signal);
    if (!game || game.id !== input.id) return { error: 'This game is unavailable.' };
    if (input.action === 'score') {
      const match = game.fixtures.find(f => String(f.id) === input.match);
      if (!match || !Number.isSafeInteger(input.version) || !Number.isInteger(input.first)
        || input.first < 0 || input.first > game.points) return { error: 'Check the score and try again.' };
      if (match.version !== input.version) {
        if (match.score?.[0] === input.first) return { game: await roundForWatch(owner, game, controller.signal) }; // Retry after a lost reply.
        return { game: await roundForWatch(owner, game, controller.signal, match.round), conflict: 'This score has changed. Check it before editing.' };
      }
      if (!game.host && (match.score || !game.my_slot || ![...match.one, ...match.two].includes(game.my_slot))) {
        return { error: 'Only the host can edit this score.' };
      }
      if (controller.signal.aborted || !await current(owner)) return signIn;
      const saved = await saveAmericanoScore(game.id, match, input.first);
      return { game: await roundForWatch(owner, saved, controller.signal) };
    }
    if (input.action === 'open' || input.action === 'start') return { game: await roundForWatch(owner, game, controller.signal, input.round) };
    return { error: 'Open the game again.' };
  } catch {
    return { error: input.action === 'score' ? 'Couldn’t confirm the score. Retry or refresh.' : 'Open the game on iPhone and try again.' };
  } finally {
    clearTimeout(timer);
  }
}
