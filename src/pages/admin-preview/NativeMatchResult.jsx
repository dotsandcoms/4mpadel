import { useState } from 'react';
import { matchScoreText, prepareMatchResult } from '../../utils/matchResult.admin.js';
import { levelGames } from '../../utils/timedRoundRobin.js';
import { matchScoring } from '../../utils/matchFormat.js';
import { hasNativeMatchResult } from './nativeDrawOperations.js';

const outcomes = { played: 'Played', walkover: 'Walkover', retirement: 'Retirement', withdrawal: 'Withdrawal' };
const emptySet = () => ({ games: ['', ''], tiebreak: ['', ''], duration: '' });
const defaults = match => ({
  kind: Object.hasOwn(outcomes, match.result_type) ? match.result_type : 'played',
  winner: match.winner_entry_id === match.entry_one_id ? '1' : match.winner_entry_id === match.entry_two_id ? '2' : '',
  detailed: Boolean(match.score_sets?.length || !match.result_summary),
  totals: match.result_summary || ['', ''],
  sets: [...(match.score_sets || [])].sort((a, b) => a.set_number - b.set_number).map(row => ({
    games: [row.entry_one_games, row.entry_two_games],
    tiebreak: [row.entry_one_tiebreak ?? '', row.entry_two_tiebreak ?? ''],
    duration: row.duration_minutes ?? '',
  })),
  reason: '',
});

export default function NativeMatchResult({ draw, match, entries, previous, onReview, onCancel, liveOnly = false, allowLiveReview = true, lockOutcome = false }) {
  const [draft, setDraft] = useState(() => previous || defaults(match));
  const [error, setError] = useState('');
  const correcting = hasNativeMatchResult(match);
  const resultLabel = draw.draw_kind === 'main' ? 'match result' : 'plate result';
  const { setsToWin, matchTiebreak, gamesToWin, timedGames, label } = matchScoring(draw, match);
  const detailed = timedGames || Boolean(gamesToWin) || draft.detailed;
  const teams = [match.entry_one_id, match.entry_two_id].map(id => entries.find(entry => entry.id === id));
  if (teams.some(team => !team)) return <p role="alert">The match teams could not be loaded.</p>;
  if (!Number.isInteger(setsToWin) || setsToWin < 1 || setsToWin > 5) return <p role="alert">This match format is unsupported.</p>;

  const showScore = liveOnly || draft.kind === 'played' || draft.kind === 'retirement';
  const update = (field, value) => setDraft(current => ({ ...current, [field]: value }));
  const setRows = Array.from({ length: Math.max(setsToWin, draft.sets.length) }, (_, index) => draft.sets[index] || emptySet());
  const goldenPoint = timedGames && draft.kind === 'played' && levelGames(setRows[0]?.games);
  const updateSet = (index, values) => update('sets', setRows.map((row, i) => i === index ? { ...row, ...values } : row));
  const reviewScore = kind => {
    try {
      const winner = kind === 'live' || (kind === 'played' && !goldenPoint) ? null : draft.winner;
      const score = prepareMatchResult({ ...draft, kind, winner, detailed, setsToWin, matchTiebreak, gamesToWin, timedGames });
      score.winner = score.winner ? teams[score.winner - 1].id : null;
      if (correcting) {
        if (!draft.reason.trim()) throw new Error('Enter a correction reason.');
        if (draw.status === 'completed' && score.winner !== match.winner_entry_id) throw new Error('Keep the original winner when correcting a completed draw.');
        score.reason = draft.reason.trim();
      }
      const heading = kind === 'live' ? 'Review live score' : correcting ? 'Review result correction' : 'Review ' + resultLabel;
      onReview({ type: 'match-result', match, timedGames, score, draft, heading, summary: match.label });
    } catch (issue) {
      setError(issue.message);
    }
  };

  return <section className="ap-native-match-score" aria-label={liveOnly ? 'Enter live score' : (correcting ? 'Correct ' : 'Enter ') + resultLabel}>
    <h3>{liveOnly ? 'Enter live score' : correcting ? 'Correct result' : 'Enter result'}</h3>
    {lockOutcome && <p>The winner and match outcome stay the same. Update the score and record the reason for the correction.</p>}
    {!liveOnly && !lockOutcome && <label>Match outcome<select value={draft.kind} onChange={event => {
      if (timedGames) update('winner', '');
      update('kind', event.target.value);
    }}>
      {Object.entries(outcomes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>}
    {!liveOnly && !lockOutcome && (draft.kind !== 'played' || goldenPoint) && <label>{goldenPoint ? 'Golden point winner' : 'Winning team'}<select value={draft.winner} onChange={event => update('winner', event.target.value)}>
      <option value="">Choose a team</option>
      {teams.map((team, index) => <option key={team.id} value={index + 1}>{team.team_name}</option>)}
    </select></label>}
    {showScore && <>
      {timedGames && <p>Enter the games won by each team. If level at 30 minutes, play one golden point and select its winner. Leave games level.</p>}
      {!timedGames && !gamesToWin && <label>Score detail<select value={draft.detailed ? 'games' : 'sets'} onChange={event => update('detailed', event.target.value === 'games')}>
        <option value="games">Games per set</option><option value="sets">Set totals only</option>
      </select></label>}
      {detailed ? <>
        {setRows.map((row, index) => <fieldset key={index}>
          <legend>{matchTiebreak && index === setsToWin * 2 - 2 ? 'Match tiebreak' : setsToWin === 1 ? label : 'Set ' + (index + 1)}</legend>
          <div className="ap-native-match-score-pair">{teams.map((team, side) => <label key={team.id}>
            {team.team_name} games<input type="number" inputMode="numeric" min="0" max={gamesToWin || undefined} value={row.games[side]}
              onChange={event => {
                if (timedGames && draft.kind === 'played' && !lockOutcome) update('winner', '');
                updateSet(index, { games: row.games.map((value, i) => i === side ? event.target.value : value) });
              }} />
          </label>)}</div>
          <details open={row.tiebreak.some(value => value !== '') || row.duration !== '' ? true : undefined}>
            <summary>{timedGames || gamesToWin ? 'Duration' : 'Tiebreak and duration'}</summary>
            {!timedGames && !gamesToWin && <div className="ap-native-match-score-pair">{teams.map((team, side) => <label key={team.id}>
              {team.team_name} tiebreak<input type="number" inputMode="numeric" min="0" value={row.tiebreak[side]}
                onChange={event => updateSet(index, { tiebreak: row.tiebreak.map((value, i) => i === side ? event.target.value : value) })} />
            </label>)}</div>}
            <label>Minutes<input type="number" inputMode="numeric" min="0" value={row.duration}
              onChange={event => updateSet(index, { duration: event.target.value })} /></label>
          </details>
        </fieldset>)}
        {setRows.length < setsToWin * 2 - 1 && <button type="button" className="ap-secondary" onClick={() => update('sets', [...setRows, emptySet()])}>Add set</button>}
      </> : <div className="ap-native-match-score-pair">{teams.map((team, index) => <label key={team.id}>
        {team.team_name} sets won<input type="number" inputMode="numeric" min="0" max={setsToWin} value={draft.totals[index]}
          onChange={event => update('totals', draft.totals.map((value, i) => i === index ? event.target.value : value))} />
      </label>)}</div>}
    </>}
    {correcting && <label>Correction reason<textarea value={draft.reason} onChange={event => update('reason', event.target.value)} /></label>}
    {error && <p role="alert">{error}</p>}
    <div className="ap-modal-actions">
      <button type="button" className="ap-secondary" onClick={onCancel}>Cancel score entry</button>
      {allowLiveReview && !liveOnly && !correcting && draft.kind === 'played' && <button type="button" className="ap-secondary" onClick={() => reviewScore('live')}>Review live score</button>}
      <button type="button" className="ap-primary" onClick={() => reviewScore(liveOnly ? 'live' : draft.kind)}>{liveOnly ? 'Review live score' : correcting ? 'Review correction' : 'Review result'}</button>
    </div>
  </section>;
}

export function NativeMatchResultReview({ action, entries }) {
  const { match, score } = action;
  const scoreText = matchScoreText({ id: match.id, result_summary: score.summary, result_type: score.kind }, score.sets.map((set, index) => ({
    match_id: match.id, set_number: index + 1, entry_one_games: set.games[0], entry_two_games: set.games[1],
    entry_one_tiebreak: set.tiebreak?.[0], entry_two_tiebreak: set.tiebreak?.[1],
  })), action.timedGames);
  const winner = entries.find(entry => entry.id === score.winner)?.team_name;
  const durations = score.sets.flatMap((set, index) => set.duration == null ? [] : [action.timedGames ? `${set.duration} min` : `Set ${index + 1} · ${set.duration} min`]);
  return <>
    {winner && <p>Winner · {winner}</p>}
    {scoreText && <p>{scoreText}</p>}
    {durations.length > 0 && <p>{durations.join(', ')}</p>}
    {score.reason && <p>Correction reason · {score.reason}</p>}
  </>;
}
