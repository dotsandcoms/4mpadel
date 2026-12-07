import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { SelectField } from '@/components/select-field';
import {
  readOwnTeamLeagueScoreSubmission, reviewTeamLeagueScoreGames, saveOwnTeamLeagueScoreSubmission,
  TeamLeagueScoreSubmissionConflict, type TeamLeagueScoreReview,
} from '@/lib/native-team-league-score-reports';
import { getTeamLeagueFixtureResult, type LeagueFixture, type LeagueGame, type LeagueSeason, type LeagueTeam } from '@/lib/native-team-league-standings';
import { supabase } from '@/lib/supabase';
import { lightBrand as brand } from '@/theme/tokens';
import { ActionButton } from './event-ui';
import { EventText as Text } from './website-ui';

type DraftGame = Omit<LeagueGame, 'sets'> & { sets: string[][] };
type ReportLoad = { review: TeamLeagueScoreReview | null; error: string; refreshPublic?: boolean };

const reportStatuses = {
  pending: 'Score sent for review',
  declined: 'Score returned by the organiser',
  approved: 'Score approved',
  superseded: 'Previous score report superseded',
} as const;

function draftGames(gameCount: number, saved: LeagueGame[] | undefined, homePairs: string[][] | null, awayPairs: string[][] | null): DraftGame[] {
  return Array.from({ length: gameCount }, (_, index) => ({
    homePlayerIds: saved?.[index]?.homePlayerIds ?? homePairs?.[index] ?? ['', ''],
    awayPlayerIds: saved?.[index]?.awayPlayerIds ?? awayPairs?.[index] ?? ['', ''],
    sets: Array.from({ length: 3 }, (_, set) => saved?.[index]?.sets[set]?.map(String) ?? ['', '']),
  }));
}

export function CaptainFixtureScoreReport({ season, fixture, teamId, actor, scopeSignal, pairs, onRefreshPublic }: {
  season: LeagueSeason; fixture: LeagueFixture; teamId: string; actor: string; scopeSignal: AbortSignal;
  pairs: string[][] | null; onRefreshPublic?: () => Promise<void>;
}) {
  const [load, setLoad] = useState<ReportLoad | null>(null);
  const [draft, setDraft] = useState<DraftGame[] | null>(null);
  const [reviewed, setReviewed] = useState<LeagueGame[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const operation = useRef<AbortController | null>(null);
  const home = season.teams.find(team => team.id === fixture.homeTeamId);
  const away = season.teams.find(team => team.id === fixture.awayTeamId);

  useEffect(() => () => operation.current?.abort(), []);

  const run = useCallback(async (action: (signal: AbortSignal) => Promise<void>) => {
    if (scopeSignal.aborted || operation.current) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    scopeSignal.addEventListener('abort', abort, { once: true });
    operation.current = controller;
    setBusy(true);
    try {
      await action(controller.signal);
    } finally {
      scopeSignal.removeEventListener('abort', abort);
      operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [scopeSignal]);
  const read = useCallback(() => void run(async signal => {
    try {
      const current = await readOwnTeamLeagueScoreSubmission(supabase, season, fixture, actor, signal);
      if (signal.aborted) return;
      if (current && current.teamId !== teamId) throw new Error('Score report team changed.');
      setLoad({ review: current, error: '' });
      if (!current?.open || current.submission?.status === 'approved') setDraft(null);
      setReviewed(null);
      setError('');
    } catch (failure) {
      if (signal.aborted) return;
      const refreshPublic = failure instanceof TeamLeagueScoreSubmissionConflict;
      setLoad(current => ({ review: current?.review ?? null, refreshPublic,
        error: refreshPublic ? 'The fixture changed. Refresh fixtures for the latest result.' : 'Could not load the score report. Try again.' }));
    }
  }), [run, season, fixture, actor, teamId]);

  useEffect(() => { read(); }, [read]);

  const receipt = load?.review;
  const submission = receipt?.submission;
  const currentSubmission = submission?.status === 'superseded' ? null : submission;
  const editable = receipt?.open && submission?.status !== 'approved';
  if (!home || !away || scopeSignal.aborted || !load || (!editable && !submission && !load.error)) return null;

  const open = () => {
    if (scopeSignal.aborted || operation.current || load.error || !editable) return;
    setDraft(draftGames(season.rules.gamesPerFixture, currentSubmission?.games, teamId === home.id ? pairs : null, teamId === away.id ? pairs : null));
    setReviewed(null);
    setError('');
  };
  const update = (index: number, updateGame: (current: DraftGame) => DraftGame) => {
    setDraft(current => current?.map((game, row) => index === row ? updateGame(game) : game) ?? null);
    setError('');
  };
  const close = () => {
    setDraft(null);
    setReviewed(null);
    setError('');
  };
  const submit = () => {
    if (scopeSignal.aborted || operation.current || load.error || !receipt || !editable || !draft) return;
    if (!reviewed) {
      try {
        setReviewed(reviewTeamLeagueScoreGames(draft, season, fixture));
        setError('');
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : 'Check the players and completed sets for every game.');
      }
      return;
    }
    void run(async signal => {
      try {
        const saved = await saveOwnTeamLeagueScoreSubmission(supabase, season, fixture, receipt, reviewed, actor, signal);
        if (signal.aborted) return;
        setLoad({ review: saved, error: '' });
        close();
      } catch (failure) {
        if (signal.aborted) return;
        setLoad({ review: receipt, error: failure instanceof TeamLeagueScoreSubmissionConflict
          ? 'The fixture or saved report changed. Reload it before submitting.'
          : 'Could not verify your submission. Reload the report to check if it was saved.' });
      }
    });
  };
  const refresh = () => {
    if (!onRefreshPublic) return;
    void run(async signal => {
      try {
        await onRefreshPublic();
      } catch {
        if (!signal.aborted) setLoad(current => current && { ...current, error: 'Could not refresh fixtures. Try again.' });
      }
    });
  };
  const result = currentSubmission && getTeamLeagueFixtureResult(currentSubmission, season.rules);

  return <View style={styles.report}>
    {submission && <View style={styles.status} accessibilityLiveRegion="polite">
      <Text style={styles.heading}>{reportStatuses[submission.status]}</Text>
      {result && <Text style={styles.detail}>Your reported result · {home.name} {result.homeGames}–{result.awayGames} {away.name}</Text>}
    </View>}
    {draft && editable && <>
      <Text accessibilityRole="header" style={styles.heading}>{reviewed ? 'Review fixture score' : 'Enter fixture score'}</Text>
      {reviewed ? <Text style={styles.detail}>The organiser will review your report before publishing the result.</Text>
        : <Text style={styles.detail}>Select the players and enter the completed sets for every game. Leave set 3 blank if it wasn’t played.</Text>}
      {reviewed ? reviewed.map((game, index) => <ScoreGameSummary key={index} {...{ game, index, home, away }} />)
        : draft.map((game, index) => <ScoreGameFields key={index} {...{ game, index, home, away }} disabled={busy || !!load.error}
          onChange={next => update(index, next)} />)}
    </>}
    {!!(load.error || error) && <Text accessibilityRole="alert" style={styles.error}>{load.error || error}</Text>}
    {load.error ? <ActionButton label={load.refreshPublic ? 'Refresh fixtures' : 'Reload score report'} secondary busy={busy}
      onPress={load.refreshPublic && onRefreshPublic ? refresh : read} /> : editable && (draft ? <>
      <ActionButton label={reviewed ? 'Send for review' : 'Review score'} busy={busy} onPress={submit} />
      {reviewed && <ActionButton label="Edit score" secondary disabled={busy} onPress={() => setReviewed(null)} />}
    </> : <ActionButton label={currentSubmission ? 'Edit score report' : 'Report fixture score'} secondary busy={busy} onPress={open} />)}
    {draft && <ActionButton label="Close score report" secondary disabled={busy} onPress={close} />}
  </View>;
}

function ScoreGameFields({ game, index, home, away, disabled, onChange }: {
  game: DraftGame; index: number; home: LeagueTeam; away: LeagueTeam; disabled: boolean;
  onChange: (updateGame: (current: DraftGame) => DraftGame) => void;
}) {
  const teams = [home, away];
  const sides = ['Home', 'Away'];
  const gameLabel = `Game ${index + 1}`;
  return <View style={styles.game}>
    <Text accessibilityRole="header" style={styles.heading}>{gameLabel}</Text>
    {(['homePlayerIds', 'awayPlayerIds'] as const).map((field, side) => <View key={field} style={styles.pair}>
      <Text style={styles.heading}>{sides[side]} · {teams[side].name}</Text>
      {([0, 1] as const).map(slot => <SelectField key={slot} searchable presentation="dialog"
        label={`${gameLabel}, ${sides[side].toLowerCase()} player ${slot + 1}`} placeholder="Choose player" disabled={disabled}
        value={game[field][slot]} onChange={id => onChange(current => ({
          ...current, [field]: slot === 0 ? [id, current[field][1]] : [current[field][0], id],
        }))}
        options={teams[side].players.filter(player => player.id !== game[field][1 - slot]).map(player => ({ value: player.id, label: player.name }))} />)}
    </View>)}
    <View style={styles.scoreRow}>
      <Text style={styles.setLabel}>Set</Text>
      {teams.map((team, side) => <Text key={team.id} style={styles.scoreLabel}>{sides[side]}</Text>)}
    </View>
    {game.sets.map((set, setIndex) => <View key={setIndex} style={styles.scoreRow}>
      <Text style={styles.setLabel}>{setIndex + 1}</Text>
      {teams.map((team, side) => <TextInput key={team.id} style={styles.scoreInput} value={set[side]} inputMode="numeric"
        accessibilityLabel={`${gameLabel}, set ${setIndex + 1}, ${sides[side].toLowerCase()} score for ${team.name}`}
        editable={!disabled} maxLength={5} onChangeText={value => onChange(current => ({ ...current,
          sets: current.sets.map((row, i) => i !== setIndex ? row : side === 0 ? [value, row[1]] : [row[0], value]),
        }))} />)}
    </View>)}
  </View>;
}

function ScoreGameSummary({ game, index, home, away }: { game: LeagueGame; index: number; home: LeagueTeam; away: LeagueTeam }) {
  const names = (team: LeagueTeam, ids: string[]) => ids.map(id => team.players.find(player => player.id === id)?.name).join(' / ');
  return <View style={styles.game}>
    <Text accessibilityRole="header" style={styles.heading}>Game {index + 1}</Text>
    <Text style={styles.detail}>Home · {names(home, game.homePlayerIds)}</Text>
    <Text style={styles.detail}>Away · {names(away, game.awayPlayerIds)}</Text>
    <Text style={styles.heading} accessibilityLabel={game.sets.map(([a, b], set) => `Set ${set + 1}, ${a} to ${b}`).join(', ')}>
      {game.sets.map(([a, b]) => `${a}–${b}`).join(' · ')}
    </Text>
  </View>;
}

const styles = StyleSheet.create({
  report: { borderTopWidth: 1, borderColor: brand.edge, paddingTop: 12, gap: 10 },
  status: { backgroundColor: brand.glass, padding: 12, gap: 4, borderRadius: 10 },
  game: { borderWidth: 1, borderColor: brand.edge, borderRadius: 12, padding: 12, backgroundColor: brand.elevated, gap: 8 },
  pair: { gap: 5 },
  heading: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: brand.premium },
  detail: { fontSize: 13, lineHeight: 19, color: brand.muted },
  error: { fontSize: 13, lineHeight: 19, color: brand.danger },
  scoreRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  setLabel: { color: brand.label, minWidth: 24, fontSize: 13 },
  scoreLabel: { flex: 1, color: brand.label, fontSize: 13, fontWeight: '600', textAlign: 'center' },
  scoreInput: { flex: 1, minHeight: 48, borderWidth: 1, borderColor: brand.edge, borderRadius: 8,
    backgroundColor: brand.page, paddingHorizontal: 8, color: brand.premium, fontSize: 16, textAlign: 'center' },
});
