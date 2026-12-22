import { useEffect, useState } from 'react';
import { refreshResultRanking } from '../utils/rankedinResults';
import useVisibleRefresh from './useVisibleRefresh';
import { supabase } from '../supabaseClient';
import { isSapaMens40RankingRow, readMens40RankingPlayer, SAPA_RANKINGS_ORG, MENS_40_CATEGORY } from '../../mobile/src/lib/website/mens-40-rankings';

export default function useLivePlayerRankings(player, enabled, includeSapa = true) {
  const key = JSON.stringify({ playerId: String(player?.id ?? ''), rankedinId: player?.rankedin_id, rankings: Array.isArray(player?.rankings) ? player.rankings : [] });
  const [refresh] = useVisibleRefresh(enabled);
  const [state, setState] = useState({ key: '', rankings: [], error: false });
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const input = JSON.parse(key);
    const originalSapa40Index = input.rankings.findIndex(isSapaMens40RankingRow);
    const refreshRows = Promise.allSettled(input.rankings.map(row => {
      if (!row.ranking_participant_id && !(input.rankedinId && row.age_group_id)) return Promise.resolve(row);
      return refreshResultRanking(row, input.rankedinId);
    }));
    const load = async () => {
      const [results, snapshotResult] = await Promise.all([
        refreshRows,
        includeSapa && /^[1-9]\d*$/.test(input.playerId)
          ? readMens40RankingPlayer(supabase, input.playerId).then(value => ({ value }), () => ({ failed: true }))
          : {},
      ]);
      const rankings = results.map((result, index) => result.status === 'fulfilled' ? result.value : input.rankings[index]);
      let error = Boolean(snapshotResult.failed) || results.some(result => result.status === 'rejected');
      const snapshot = snapshotResult.value;
      if (snapshot && !cancelled) {
        const standardRow = {
          org: 'SAPA Ranking', age_group: MENS_40_CATEGORY.label, match_type: 'Men-Doubles',
          ranking_id: SAPA_RANKINGS_ORG, ranking_type: 3, age_group_id: 3,
        };
        let officialRow = rankings[originalSapa40Index];
        const savedParticipant = String(officialRow?.ranking_participant_id ?? '');
        if (snapshot.participantId && savedParticipant !== snapshot.participantId) {
          try {
            officialRow = await refreshResultRanking({ ...standardRow, ...officialRow,
              ranking_participant_id: snapshot.participantId, age_group_id: 3 }, input.rankedinId);
          } catch {
            error = true;
            if (savedParticipant) officialRow = { ...officialRow, details: [] };
          }
        }
        const updatedSapa40 = {
          ...standardRow, ...officialRow, rank: snapshot.rank, points: snapshot.points,
          ranking_participant_id: snapshot.participantId || officialRow?.ranking_participant_id,
          details: [...snapshot.details, ...(officialRow?.details || [])],
        };
        if (originalSapa40Index < 0) rankings.push(updatedSapa40);
        else rankings[originalSapa40Index] = updatedSapa40;
      }
      if (!cancelled) setState({ key, rankings, error });
    };
    void load();
    return () => { cancelled = true; };
  }, [key, enabled, refresh, includeSapa]);
  return state.key === key ? state : { rankings: Array.isArray(player?.rankings) ? player.rankings : [], error: false };
}
