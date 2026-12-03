import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { SelectField } from '@/components/select-field';
import { clubLeagueFixtureBooking, clubLeagueFixtureScore, clubLeaguePointsLabel, clubLeagueSelection, type ClubLeagueLink, type PublicClubLeague, type ClubLeagueFixture, type NativeClubLeagueSeason } from '@/lib/club-league-publication';
import { ClubScoreSubmissionConflict, clubScoreSets, clubScoreSubmissionStatus, confirmClubScoreSubmission,
  readClubScoreConfirmations, readOwnClubScoreSubmissions, saveOwnClubScoreSubmission,
  type ClubScoreConfirmationReceipt, type ClubScoreProposal, type ClubScoreSubmission, type ClubScoreSubmissions } from '@/lib/club-league-score-submissions';
import { supabase } from '@/lib/supabase';
import { ActionButton } from './event-ui';
import { useClubTimeActions } from './club-league-time-proposal';
import { EventText as Text } from './website-ui';
import { lightBrand as brand } from '@/theme/tokens';

type FixtureCards = { fixtures: ClubLeagueFixture[]; entries: Map<string, string>; matchId?: string | null };

type FixtureAction = (fixture: ClubLeagueFixture) => ReactNode;

function Fixtures({ fixtures, entries, matchId, timeAction, scoreAction }: FixtureCards & {
  timeAction?: FixtureAction; scoreAction?: FixtureAction;
}) {
  if (!fixtures.length) return <Text style={styles.detail}>No fixtures were published for this pool.</Text>;
  return <>{fixtures.map(fixture => <View key={fixture.id} style={[styles.card, fixture.id === matchId && styles.selected]}>
    <Text style={styles.name}>{entries.get(fixture.homeId)} vs {entries.get(fixture.awayId)}</Text>
    <Text style={styles.detail}>{clubLeagueFixtureBooking(fixture)}</Text>
    <Text style={styles.detail}>{fixture.status === 'played' ? clubLeagueFixtureScore(fixture) || 'Set scores not published' : 'No result published'}</Text>
    {timeAction?.(fixture)}
    {scoreAction?.(fixture)}
  </View>)}</>;
}

type ScoreScope = { actor: string; controller: AbortController };
type ScoreRead = {
  scope: ScoreScope;
  controller: AbortController;
  receipt: ClubScoreSubmissions | null;
  confirmation: Awaited<ReturnType<typeof readClubScoreConfirmations>>;
  ownFailed: boolean;
  confirmationFailed: boolean;
};
type RefreshResult = (confirmation: ClubScoreConfirmationReceipt, signal: AbortSignal) => Promise<void>;

function ClubScoreFixtures({ season, onRefreshResult, onRefreshPublic, ...props }: FixtureCards & {
  season: NativeClubLeagueSeason; onRefreshResult?: RefreshResult; onRefreshPublic?: () => void;
}) {
  const [read, setRead] = useState<ScoreRead | null>(null);
  const [player, setPlayer] = useState<ScoreScope | null>(null);
  const [attempt, setAttempt] = useState(0);
  const scope = useRef<ScoreScope | null>(null);
  const scoreController = useRef<AbortController | null>(null);
  const isCurrent = useCallback((value: ScoreScope) => scope.current === value && !value.controller.signal.aborted, []);
  useFocusEffect(useCallback(() => {
    let focused = true, observed = false;
    let actor: string | null | undefined;
    const update = (id: string | null) => {
      if (!focused) return;
      observed = true;
      if (actor === id) return;
      actor = id;
      scope.current?.controller.abort();
      scope.current = null;
      setRead(null);
      setPlayer(null);
      if (!id) return;
      const next = { actor: id, controller: new AbortController() };
      scope.current = next;
      setPlayer(next);

    };
    const { data } = supabase.auth.onAuthStateChange((_event, session) => update(session?.user.id ?? null));
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!observed && !error) update(data.session?.user.id ?? null);
    }).catch(() => {});
    return () => {
      focused = false;
      scope.current?.controller.abort();
      scope.current = null;
      setRead(null);
      setPlayer(null);
      data.subscription.unsubscribe();
    };
  }, [season]));
  useEffect(() => {
    if (!player || !isCurrent(player)) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    scoreController.current = controller;
    player.controller.signal.addEventListener('abort', abort, { once: true });
    void Promise.allSettled([
      readOwnClubScoreSubmissions(supabase, season.eventId, player.actor, controller.signal),
      readClubScoreConfirmations(supabase, season.eventId, player.actor, controller.signal),
    ]).then(([own, confirmation]) => {
      if (controller.signal.aborted || !isCurrent(player)) return;
      setRead({
        scope: player,
        controller,
        receipt: own.status === 'fulfilled' ? own.value : null,
        confirmation: confirmation.status === 'fulfilled' ? confirmation.value : null,
        ownFailed: own.status === 'rejected',
        confirmationFailed: confirmation.status === 'rejected',
      });
    });
    return () => {
      abort();
      player.controller.signal.removeEventListener('abort', abort);
    };
  }, [player, season.eventId, attempt, isCurrent]);

  const retry = () => {
    scoreController.current?.abort();
    setRead(null);
    setAttempt(value => value + 1);
  };
  const current = read && !read.controller.signal.aborted && isCurrent(read.scope) ? read : null;
  const activeRound = season.rounds[0];
  const { timeAction, timeNotice } = useClubTimeActions(season.eventId,
    activeRound.state === 'published' ? activeRound.number : null, season.revision, player, onRefreshPublic);
  const receipts = new Map(current?.receipt?.round === activeRound.number
    ? current.receipt.fixtures.map(row => [row.fixtureId, row.submission]) : []);
  const proposals = current?.confirmation?.round === activeRound.number ? current.confirmation.submissions : [];
  return <>
    {timeNotice}
    {(current?.ownFailed || current?.confirmationFailed) && <View style={styles.card}>
      {current.ownFailed && <Text accessibilityRole="alert" style={styles.error}>Could not check your score submissions.</Text>}
      {current.confirmationFailed && <Text accessibilityRole="alert" style={styles.error}>Could not check opponent scores.</Text>}
      <ActionButton label="Retry match scores" secondary onPress={retry} />
    </View>}
    <Fixtures {...props} timeAction={timeAction} scoreAction={fixture => {
      if (!current) return null;
      const submission = receipts.get(fixture.id) ?? null;
      const currentFixture = activeRound.state === 'published' && fixture.status === 'unplayed';
      const editable = currentFixture && receipts.has(fixture.id)
        && (!submission || submission.status === 'pending' || submission.status === 'declined');
      const offered = currentFixture ? proposals.filter(proposal => proposal.fixtureId === fixture.id) : [];
      if (!editable && !submission && !offered.length) return null;
      const owner = current.scope;
      return <FixtureScoreSubmission key={owner.actor + ':' + fixture.id}
        home={props.entries.get(fixture.homeId) ?? 'Home'} away={props.entries.get(fixture.awayId) ?? 'Away'}
        submission={submission} editable={editable} proposals={offered} scopeSignal={current.controller.signal} onReload={retry}
        onConfirm={(proposal, signal) => confirmClubScoreSubmission(supabase, season.eventId, owner.actor, activeRound.number, proposal, signal)}
        onRefreshResult={onRefreshResult}
        onSave={async (sets, signal) => {
          const saved = await saveOwnClubScoreSubmission(supabase, season.eventId, owner.actor, fixture.id, submission?.revision ?? 0, sets, signal);
          if (signal.aborted || !isCurrent(owner)) return;
          setRead(previous => previous?.scope === owner && previous.receipt ? {
            ...previous,
            receipt: { ...previous.receipt, fixtures: previous.receipt.fixtures.map(row =>
              row.fixtureId === saved.fixtureId ? { ...row, submission: saved } : row) },
          } : previous);
        }} />;
    }} />
  </>;
}

const scoreText = (sets: number[][]) => sets.map(([home, away]) => `${home}–${away}`).join(' · ');
const emptySet = () => ['', ''];

function FixtureScoreSubmission({ home, away, submission, editable, proposals, scopeSignal, onSave, onReload, onConfirm, onRefreshResult }: {
  home: string;
  away: string;
  submission: ClubScoreSubmission | null;
  editable: boolean;
  proposals: ClubScoreProposal[];
  scopeSignal: AbortSignal;
  onSave: (sets: number[][], signal: AbortSignal) => Promise<void>;
  onReload: () => void;
  onConfirm: (proposal: ClubScoreProposal, signal: AbortSignal) => Promise<ClubScoreConfirmationReceipt>;
  onRefreshResult?: RefreshResult;
}) {
  const [draft, setDraft] = useState<string[][] | null>(null);
  const [reviewed, setReviewed] = useState<number[][] | null>(null);
  const [selected, setSelected] = useState<ClubScoreProposal | null>(null);
  const [confirmed, setConfirmed] = useState<ClubScoreConfirmationReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [error, setError] = useState('');
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  const open = () => {
    if (scopeSignal.aborted || !editable || operation.current || needsReload) return;
    setSelected(null);
    const values = submission?.sets.map(row => row.map(String)) ?? [];
    while (values.length < 3) values.push(emptySet());
    setDraft(values);
    setReviewed(null);
    setError('');
  };
  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (scopeSignal.aborted || operation.current) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    scopeSignal.addEventListener('abort', abort, { once: true });
    operation.current = controller;
    setBusy(true);
    try {
      await action(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) {
        setNeedsReload(true);
        setError(failure instanceof ClubScoreSubmissionConflict ? failure.message
          : 'Could not verify the action. Reload to check whether the score was saved.');
      }
    } finally {
      scopeSignal.removeEventListener('abort', abort);
      operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const refresh = async (confirmation: ClubScoreConfirmationReceipt, signal: AbortSignal) => {
    // The score is already official. A failed refresh must not offer to confirm it again.
    try { await onRefreshResult?.(confirmation, signal); } catch { /* The player can retry the public reload. */ }
  };
  const save = () => {
    if (scopeSignal.aborted || operation.current || needsReload || !editable || !draft) return;
    if (!reviewed) {
      try { setReviewed(clubScoreSets(draft)); setError(''); }
      catch (failure) { setError(failure instanceof Error ? failure.message : 'Check the completed sets.'); }
      return;
    }
    void run(async signal => {
      await onSave(reviewed, signal);
      if (!signal.aborted) { setDraft(null); setReviewed(null); }
    });
  };
  const confirm = () => {
    if (needsReload || !selected || !proposals.includes(selected)) return;
    void run(async signal => {
      const receipt = await onConfirm(selected, signal);
      if (signal.aborted) return;
      setConfirmed(receipt);
      setSelected(null);
      await refresh(receipt, signal);
    });
  };
  const choose = (proposal: ClubScoreProposal) => {
    if (scopeSignal.aborted || operation.current || needsReload) return;
    setSelected(proposal);
    setError('');
  };
  const cancel = () => {
    setSelected(null); setDraft(null); setReviewed(null); setError('');
  };
  const form = selected?.sets ?? (editable ? reviewed ?? draft : null);
  const check = !!(reviewed || selected);

  return <View style={styles.submission}>
    {submission && !confirmed && <View accessibilityLiveRegion="polite">
      <Text style={styles.name}>{clubScoreSubmissionStatus(submission.status)}</Text>
      <Text style={styles.detail}>Your submission · {scoreText(submission.sets)}</Text>
    </View>}
    {confirmed ? <>
      <Text accessibilityLiveRegion="polite" style={styles.name}>Score confirmed</Text>
      <ActionButton label="Refresh result" secondary busy={busy} onPress={() => void run(signal => refresh(confirmed, signal))} />
    </> : form ? <>
      <Text accessibilityRole="header" style={styles.name}>{selected ? 'Review opponent score' : check ? 'Review match score' : 'Enter completed sets'}</Text>
      <View style={styles.scoreRow}>
        <Text style={styles.setLabel}>Set</Text>
        <Text style={styles.scoreSide}>Home · {home}</Text>
        <Text style={styles.scoreSide}>Away · {away}</Text>
      </View>
      {form.map((set, index) => <View key={index} style={styles.scoreRow}>
        <Text style={styles.setLabel}>{index + 1}</Text>
        {[home, away].map((name, side) => check ? <Text key={side} style={styles.scoreValue}>{set[side]}</Text>
          : <TextInput key={side} style={styles.scoreInput} value={String(set[side])} inputMode="numeric"
            accessibilityLabel={`Set ${index + 1}, ${side === 0 ? 'home' : 'away'} score for ${name}`}
            editable={!busy && !needsReload} maxLength={5}
            onChangeText={value => {
              setDraft(current => current?.map((row, rowIndex) => index === rowIndex
                ? row.map((previous, sideIndex) => sideIndex === side ? value : previous) : row) ?? null);
              setError('');
            }} />)}
      </View>)}
      {!check && <Text style={styles.detail}>Leave the third set blank if it was unnecessary.</Text>}
      {reviewed && <Text style={styles.detail}>Your submission will be checked before this result is published.</Text>}
      {selected && <Text style={styles.detail}>Confirming publishes this result and updates the standings.</Text>}
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {needsReload ? <ActionButton label="Reload score submissions" busy={busy} onPress={onReload} /> : selected ? <>
        <ActionButton label="Confirm and publish score" busy={busy} onPress={confirm} />
        {editable && <ActionButton label="Enter a different score" secondary disabled={busy} onPress={open} />}
      </> : <>
        <ActionButton label={reviewed ? 'Send for review' : 'Review score'} busy={busy} onPress={save} />
        {reviewed && <ActionButton label="Edit score" secondary disabled={busy} onPress={() => setReviewed(null)} />}
      </>}
      <ActionButton label="Cancel" secondary disabled={busy} onPress={cancel} />
    </> : needsReload ? <ActionButton label="Reload score submissions" secondary onPress={onReload} /> : <>
      {proposals.map((proposal, index) => <View key={proposal.id} style={styles.proposal}>
        <Text style={styles.detail}>Opponent report · {scoreText(proposal.sets)}</Text>
        <ActionButton label={proposals.length === 1 ? 'Review opponent score' : `Review opponent score ${index + 1}`}
          secondary onPress={() => choose(proposal)} />
      </View>)}
      {editable && <ActionButton secondary label={submission ? 'Correct score' : 'Submit match score'} onPress={open} />}
    </>}
  </View>;
}

export function ClubLeagueRoundView({ round, tab, poolId, roundId, matchId, readOnly = false, onRefreshResult, onRefreshPublic }: {
  round: PublicClubLeague; tab: 'Players' | 'Draws' | 'Results'; poolId?: string; roundId?: string; matchId?: string;
  readOnly?: boolean;
  onRefreshResult?: RefreshResult;
  onRefreshPublic?: () => void;
}) {
  const request = JSON.stringify([roundId, poolId, matchId]);
  const [choice, setChoice] = useState<{ request: string; round?: string; pool?: string } | null>(null);
  const link: ClubLeagueLink = choice?.request === request ? choice : { round: roundId, pool: poolId, match: matchId };
  const { pool, roundNumber, pools } = clubLeagueSelection(round, link);
  const firstParty = round.source === 'native';
  const highlighted = link.match;
  const entries = new Map(pool.entries.map(entry => [entry.id, entry.name]));
  const results = pool.fixtures.filter(fixture => fixture.status === 'played');
  return <View style={styles.stack}>
    {firstParty && (round.rounds.length > 1
      ? <SelectField label="Club League round" value={String(roundNumber)}
        options={round.rounds.map(item => ({ value: String(item.number), label: `Round ${item.number}` }))}
        onChange={round => setChoice({ request, round })} />
      : <Text style={styles.detail}>Round {roundNumber}</Text>)}
    {pools.length > 1 ? <SelectField label="Club League pool" value={pool.id} searchable
      options={pools.map(item => ({ value: item.id, label: item.name }))}
      onChange={pool => setChoice({ request, pool, round: roundNumber == null ? undefined : String(roundNumber) })} />
      : firstParty && <Text style={styles.detail}>{pool.name}</Text>}
    <Text accessibilityRole="header" style={styles.heading}>{tab === 'Draws' ? 'Fixtures' : tab}</Text>
    {tab === 'Players' && pool.entries.map(entry => <View key={entry.id} style={styles.card}>
      <Text style={styles.name}>{entry.name}</Text>
      {entry.players.map((player, index) => <Text key={player.id ?? player.providerId ?? index} style={styles.detail}>{player.name}</Text>)}
    </View>)}
    {tab === 'Draws' && (!readOnly && round.source === 'native' && round.rounds[0].number === roundNumber
      ? <ClubScoreFixtures season={round} fixtures={pool.fixtures} entries={entries} matchId={highlighted}
        onRefreshResult={onRefreshResult} onRefreshPublic={onRefreshPublic} />
      : <Fixtures fixtures={pool.fixtures} entries={entries} matchId={highlighted} />)}
    {tab === 'Results' && <>
      {[...pool.standings].sort((a, b) => a.position - b.position).map(row => {
        const record = [row.played != null && `Played ${row.played}`, row.wins != null && `Won ${row.wins}`, row.draws != null && `Drawn ${row.draws}`, row.losses != null && `Lost ${row.losses}`].filter(Boolean).join(' · ');
        return <View key={row.entryId} style={styles.card}>
          <Text style={styles.name}>#{row.position} · {entries.get(row.entryId)}</Text>
          {!!record && <Text style={styles.detail}>{record}</Text>}
          {firstParty && <Text style={styles.detail}>Sets {row.setsFor}–{row.setsAgainst} · Games {row.gamesFor}–{row.gamesAgainst}</Text>}
        </View>;
      })}
      {!firstParty && <Text style={styles.detail}>{clubLeaguePointsLabel(round)}</Text>}
      {results.length ? <Fixtures fixtures={results} entries={entries} matchId={highlighted} /> : <Text style={styles.detail}>No match results were published for this pool.</Text>}
    </>}
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  card: { gap: 4, padding: 14, backgroundColor: '#fff', borderColor: brand.edge, borderWidth: 1, borderRadius: 14 },
  selected: { borderColor: brand.accent, borderWidth: 2 },
  heading: { color: brand.premium, fontSize: 18, fontWeight: '700' },
  name: { color: brand.premium, fontSize: 15, fontWeight: '600' },
  detail: { color: brand.muted, fontSize: 13, lineHeight: 19 },
  submission: { borderTopWidth: 1, borderColor: brand.edge, marginTop: 10, paddingTop: 10, gap: 8 },
  proposal: { gap: 4 },
  scoreRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  setLabel: { color: brand.muted, width: 27, fontSize: 13, textAlign: 'center' },
  scoreSide: { color: brand.muted, flex: 1, fontSize: 12, textAlign: 'center' },
  scoreValue: { color: brand.premium, flex: 1, fontSize: 16, textAlign: 'center', fontVariant: ['tabular-nums'] },
  scoreInput: { flex: 1, minHeight: 46, borderWidth: 1, borderColor: brand.edge, borderRadius: 8, color: brand.premium, textAlign: 'center', fontSize: 16 },
  error: { color: brand.danger, fontSize: 13, lineHeight: 19 },
});
