import type { PlayerMatch } from './matches';
import { playerCompletedMatchRow, readPlayerCompletedMatches } from './player-completed-matches';
import { supabase } from './supabase';

type ScorePair = [number, number];
type MatchRow = {
  match_id: string;
  event_name: string;
  division_name: string;
  round_label: string;
  match_date: string | null;
  team_one: string[];
  team_two: string[];
  winner_slot: 1 | 2;
  retired: boolean;
  sets: ScorePair[];
  result_summary: ScorePair | null;
};

export type NativePlayerMatch = { id: string; match: PlayerMatch; retired: boolean };
const matchDate = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'Africa/Johannesburg' });

function toPlayerMatch(row: MatchRow): NativePlayerMatch {
  const [teamOne, teamOnePartner] = row.team_one;
  const [teamTwo, teamTwoPartner] = row.team_two;
  const withSets = row.sets.length > 0;
  const scores = withSets ? row.sets : row.result_summary ? [row.result_summary] : [];
  return {
    id: row.match_id,
    retired: row.retired,
    match: {
      MatchId: row.match_id,
      Info: {
        EventName: [row.event_name, row.division_name, row.round_label].filter(Boolean).join(' · '),
        Date: row.match_date ? matchDate.format(new Date(row.match_date)) : null,
        Challenger: { Name: teamOne, IsWinner: row.winner_slot === 1 },
        Challenger1: { Name: teamOnePartner },
        Challenged: { Name: teamTwo, IsWinner: row.winner_slot === 2 },
        Challenged1: { Name: teamTwoPartner },
      },
      Score: { Score: scores.map(([Score1, Score2]) => ({ Score1, Score2 })), IsSummary: !withSets },
    },
  };
}

export async function fetchPublicPlayerNativeMatches(playerId: string, signal?: AbortSignal): Promise<NativePlayerMatch[] | null> {
  if (!/^[1-9]\d*$/.test(playerId)) throw new Error('Player not found.');
  const receipt = await readPlayerCompletedMatches(supabase, playerId, signal);
  if (signal?.aborted) return null;
  if (receipt) return receipt.matches.map(result => ({ id: result.id, match: playerCompletedMatchRow(result), retired: result.retired }));
  if (receipt === null) return null;

  const request = supabase.rpc('get_public_player_native_matches', { p_player_id: playerId });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (signal?.aborted) return null;
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error || !Array.isArray(data)) throw new Error('4M match results could not be loaded.');
  return data.map(toPlayerMatch);
}
