import { generateQuickAmericano, type AmericanoFixture, type AmericanoState } from './americano-core';
import { searchPattern } from './app-search';
import { nameFromUser, type ClubRow, type PlayerRow } from './profile';
import { supabase } from './supabase';

export type GamePlayer = { key: string; name: string; profileId?: number; club?: string; image?: string | null; nationality?: string | null };
export type GameFixture = AmericanoFixture & { version: number };
type HomeClubFields = Pick<PlayerRow, 'club_id' | 'home_club'>;
export type AmericanoHost = { homeClub: HomeClubFields | null; player: GamePlayer | null };
type QuickAmericanoPlayer = AmericanoState['players'][number] & { image_url?: string | null; nationality?: string | null; profile_id?: number | null };
export type QuickAmericano = Omit<AmericanoState, 'fixtures' | 'players'> & {
  id: string; name: string; club: string | null; players: QuickAmericanoPlayer[]; fixtures: GameFixture[];
  host: boolean; my_slot: string | null;
};
export type QuickAmericanoSummary = {
  id: string; name: string; club: string | null; players: number; host: boolean; created_at: string;
};
export const quickAmericanoId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const maxAmericanoPlayers = 64;

function gameError(error: { code?: string; message?: string }, fallback: string) {
  if (error.code === 'PGRST202' || error.code === '42883') return new Error('Quick Americano is awaiting its server update.');
  if (['22023', '42501', '40001'].includes(error.code ?? '') && error.message) return new Error(error.message);
  return new Error(fallback);
}

export async function searchAmericanoPlayers(query: string, signal: AbortSignal): Promise<GamePlayer[]> {
  const { data, error } = await supabase.from('players_public').select('id,name,home_club,image_url,nationality')
    .ilike('name', searchPattern(query)).order('name').order('id').limit(8).abortSignal(signal);
  if (error) throw error;
  return (data ?? []).map(row => ({
    key: 'player-' + row.id, name: row.name || 'Unnamed player',
    profileId: Number(row.id), club: row.home_club || undefined, image: row.image_url, nationality: row.nationality,
  }));
}

// Look up the signed-in host rather than trusting any roster or route parameters.
export async function fetchAmericanoHost(signal: AbortSignal): Promise<AmericanoHost | null> {
  const { data, error } = await supabase.auth.getUser();
  if (error) throw error;
  const email = data.user?.email?.trim();
  if (!email || signal.aborted) return null;
  const profile = await supabase.from('players').select('id,name,image_url,approved,club_id,home_club,nationality')
    .ilike('email', email.replace(/[\\%_]/g, '\\$&')).abortSignal(signal).maybeSingle();
  if (profile.error) throw profile.error;
  const row = profile.data;
  const { firstName, lastName } = nameFromUser(data.user);
  const accountName = [firstName, lastName].join(' ').trim();
  const name = row?.name?.trim() || (accountName.toLowerCase() === email.toLowerCase() ? '' : accountName);
  const profileId = row?.approved ? Number(row.id) : undefined;
  return {
    homeClub: row,
    player: name ? {
      key: profileId == null ? 'host' : 'player-' + profileId,
      name,
      profileId,
      club: row?.home_club || undefined,
      image: profileId == null ? undefined : row?.image_url,
      nationality: profileId == null ? undefined : row?.nationality,
    } : null,
  };
}

export function resolveAmericanoHomeClub(host: HomeClubFields | null, clubs: ClubRow[]): ClubRow | undefined {
  const savedId = String(host?.club_id ?? '');
  const savedName = host?.home_club?.trim().toLowerCase();
  const named = savedName ? clubs.filter(club => club.name.trim().toLowerCase() === savedName) : [];
  return clubs.find(club => club.id === savedId) ?? (named.length === 1 ? named[0] : undefined);
}

export async function startQuickAmericano(input: {
  id: string; name: string; points: number; courts: number; rounds: number; clubId: string; players: GamePlayer[];
}): Promise<string> {
  const { id, name, points, courts, rounds, clubId, players } = input;
  const draw = generateQuickAmericano(players.map((player, index) => ({ id: String(index + 1), name: player.name })), { points, courts, rounds });
  const { data, error } = await supabase.rpc('start_quick_americano', {
    p_id: id, p_name: name.trim(), p_points: points, p_courts: courts, p_rounds: rounds, p_club: clubId || null,
    p_players: players.map(player => ({ name: player.name, profile_id: player.profileId ?? null })),
    p_matches: draw.fixtures.map(match => ({
      round: match.round, court: match.court, wave: match.wave, one: match.one.map(Number), two: match.two.map(Number),
    })),
  });
  if (error?.code === '22023' && players.length % 4 && error.message.startsWith('Use groups of four players')) {
    throw new Error('Games with rotating sit-outs need the latest server update.');
  }
  if (error) throw gameError(error, 'The game couldn’t start. Try again.');
  return data;
}

export async function readQuickAmericano(id: string, signal?: AbortSignal): Promise<QuickAmericano | null> {
  if (!quickAmericanoId.test(id)) return null;
  let request = supabase.rpc('get_quick_americano', { p_id: id });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw gameError(error, 'This game couldn’t load. Try again.');
  return data;
}

export async function listQuickAmericanos(signal: AbortSignal): Promise<QuickAmericanoSummary[]> {
  const { data, error } = await supabase.rpc('list_quick_americanos').abortSignal(signal);
  if (error) throw gameError(error, 'Your games couldn’t load. Try again.');
  return data ?? [];
}

export async function saveAmericanoScore(id: string, match: GameFixture, points: number): Promise<QuickAmericano> {
  const { data, error } = await supabase.rpc('score_quick_americano', {
    p_id: id, p_match: match.id, p_version: match.version, p_score: points,
  });
  if (error) throw gameError(error, 'The score couldn’t save. Try again.');
  return data;
}

export async function deleteQuickAmericano(id: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('delete_quick_americano', { p_id: id });
  if (error) throw gameError(error, 'The game couldn’t be deleted. Try again.');
  return data === true;
}
