import type { HomePlayer, ProfilePlayer } from './home';
import { fetchProfileStats, type ProfileStats } from './profile';
import { readPlayerCompletedMatches, type PlayerCompletedMatch } from './player-completed-matches';
import { localPlayerCountryFlag } from './player-hub';
import { courtSideLabel, playingHandLabel } from './player-preferences';
import { resolveSapaMainRanking } from './sapa-main-ranking';
import { supabase } from './supabase';

type Player = HomePlayer & Partial<ProfilePlayer>;
const label = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 80) || undefined : undefined;

export function watchResult(result: PlayerCompletedMatch) {
  const pairs = result.sets.length ? result.sets : result.resultSummary ? [result.resultSummary] : [];
  const first = result.playerTeam === 1;
  return {
    fixture: result.fixtureId ?? result.id, title: result.eventName.slice(0, 80), round: label(result.roundLabel),
    won: result.playerTeam === result.winnerTeam,
    at: result.playedAt ? Date.parse(result.playedAt) : undefined,
    opponents: (first ? result.teamTwo : result.teamOne).join(' & ').slice(0, 100),
    retired: result.retired, summary: !result.sets.length && !!result.resultSummary,
    score: pairs.slice(0, 5).map(([a, b]) => first ? a + '–' + b : b + '–' + a).join('  '),
  };
}

export function watchProfile(player: Player, career: ProfileStats | null, matches: PlayerCompletedMatch[]) {
  const ranking = resolveSapaMainRanking(player);
  const details = ranking?.row.details;
  // These are published event credits. A ranking balance change can also
  // include expired points, so never attribute that difference to a match.
  const awards = Array.isArray(details) ? details.flatMap(row => {
    const title = label(row?.name);
    const points = typeof row?.points === 'number' || label(row?.points) ? Number(row.points) : NaN;
    return title && Number.isFinite(points) && points >= 0 ? [{ title, points, date: label(row.date) }] : [];
  }).slice(0, 5) : [];
  return {
    name: label(player.name) || 'My profile', flag: localPlayerCountryFlag(player.nationality),
    club: label(player.home_club), region: label(player.region), hand: playingHandLabel(player.playing_hand),
    side: courtSideLabel(player.court_side), racket: label(player.racket_brand),
    rating: typeof player.skill_rating === 'number' && Number.isFinite(player.skill_rating) ? player.skill_rating : undefined,
    rank: ranking?.rank, points: ranking?.points, division: ranking?.label, awards,
    career: career ? { wins: career.wins, losses: career.losses, form: career.lastFive.join(''), at: career.savedAt ? Date.parse(career.savedAt) : undefined } : undefined,
    results: matches.slice(0, 5).map(watchResult),
  };
}
export type WatchProfile = ReturnType<typeof watchProfile>;

export async function loadWatchProfile(player: Player): Promise<WatchProfile> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>(resolve => {
    timer = setTimeout(() => { controller.abort(); resolve(null); }, 3500);
  });
  try {
    const [stats, history] = await Promise.all([
      Promise.race([fetchProfileStats({ ...player, match_form: player.match_form ?? null }).catch(() => null), timeout]),
      Promise.race([readPlayerCompletedMatches(supabase, player.id, controller.signal).catch(() => null), timeout]),
    ]);
    return watchProfile(player, stats, history?.matches ?? []);
  } finally { clearTimeout(timer); }
}
