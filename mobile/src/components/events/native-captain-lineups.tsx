import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { SelectField } from '@/components/select-field';
import { drawMatchWhen } from '@/lib/tournament-draw';
import type { LeagueFixture, LeagueSeason } from '@/lib/native-team-league-standings';
import { supabase } from '@/lib/supabase';
import { CaptainLineupConflict, readVerifiedCaptainLineups, reviewCaptainPairs, saveCaptainLineup,
  type CaptainFixture, type CaptainLineups } from '@/lib/team-league-captain-lineups';
import { lightBrand as brand } from '@/theme/tokens';
import { ActionButton } from './event-ui';
import { CaptainFixtureScoreReport } from './native-team-score-reports';
import { EventText as Text } from './website-ui';

type Scope = { actor: string; season: LeagueSeason; controller: AbortController };
type Read = { scope: Scope; captain: CaptainLineups | null; failed: boolean };
type FixtureAction = (fixture: LeagueFixture) => ReactNode;

export function NativeCaptainFixtures({ season, onRefreshPublic, children }: {
  season: LeagueSeason; children: (fixtureAction: FixtureAction, notice: ReactNode) => ReactNode;
  onRefreshPublic?: () => Promise<void>;
}) {
  const [actor, setActor] = useState<string | null>(null);
  const owner = useRef<string | null | undefined>(undefined);
  const active = useRef<Scope | null>(null);
  const [receipt, setReceipt] = useState<Read | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (season.state !== 'published') return;
    let mounted = true, observed = false;
    const update = (id: string | null) => {
      if (!mounted) return;
      observed = true;
      if (owner.current === id) return;
      owner.current = id;
      active.current?.controller.abort();
      setReceipt(null);
      setActor(id);
    };
    const { data } = supabase.auth.onAuthStateChange((_event, session) => update(session?.user.id ?? null));
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!observed && !error) update(data.session?.user.id ?? null);
    }).catch(() => {});
    return () => {
      mounted = false;
      owner.current = undefined;
      active.current?.controller.abort();
      setReceipt(null);
      setActor(null);
      data.subscription.unsubscribe();
    };
  }, [season.state]);

  const inScope = useCallback((scope: Scope) =>
    !scope.controller.signal.aborted && active.current === scope && owner.current === scope.actor, []);
  useFocusEffect(useCallback(() => {
    if (!actor || actor !== owner.current || season.state !== 'published') return;
    const scope = { actor, season, controller: new AbortController() };
    active.current = scope;
    void readVerifiedCaptainLineups(supabase, season, actor, scope.controller.signal).then(captain => {
      if (inScope(scope)) setReceipt({ scope, captain, failed: false });
    }).catch(() => {
      if (inScope(scope)) setReceipt({ scope, captain: null, failed: true });
    });
    return () => {
      scope.controller.abort();
      if (active.current === scope) active.current = null;
      setReceipt(current => current?.scope === scope ? null : current);
    };
  }, [actor, season, attempt, inScope]));

  const current = receipt?.scope.season === season && receipt.scope.actor === actor ? receipt : null;
  const reload = async (scope: Scope, fixtureId: string, signal: AbortSignal) => {
    const captain = await readVerifiedCaptainLineups(supabase, scope.season, scope.actor, signal);
    if (!inScope(scope) || signal.aborted) return null;
    setReceipt({ scope, captain, failed: false });
    return captain?.fixtures.find(fixture => fixture.id === fixtureId) ?? null;
  };

  return children(publicFixture => {
    const captain = current?.captain;
    const fixture = captain?.fixtures.find(item => item.id === publicFixture.id);
    if (!current || !captain || !fixture) return null;
    const { scope } = current;
    const scored = publicFixture.games.length > 0;
    return <CaptainFixtureLineup key={`${scope.actor}:${fixture.id}:${season.revision}`} captain={captain} fixture={fixture}
      scored={scored} actor={scope.actor} scopeSignal={scope.controller.signal}
      scoreAction={!scored && <CaptainFixtureScoreReport season={season} fixture={publicFixture} teamId={captain.teamId}
        actor={scope.actor} scopeSignal={scope.controller.signal} pairs={fixture.pairs} onRefreshPublic={onRefreshPublic} />}
      onReload={signal => reload(scope, fixture.id, signal)}
      onSaved={saved => {
        if (!inScope(scope)) return;
        setReceipt(value => value?.scope === scope && value.captain ? {
          ...value, captain: { ...value.captain, fixtures: value.captain.fixtures.map(item => item.id === saved.id ? saved : item) },
        } : value);
      }} />;
  }, current?.failed ? <View style={styles.stack}>
    <Text accessibilityRole="alert" style={styles.error}>Could not check your captain line-ups.</Text>
    <ActionButton label="Retry captain line-ups" secondary onPress={() => setAttempt(value => value + 1)} />
  </View> : null);
}

const canEdit = (fixture: CaptainFixture, scored: boolean) => fixture.editable && !scored && Date.parse(fixture.startsAt) > Date.now();

function CaptainFixtureLineup({ captain, fixture, scored, actor, scopeSignal, scoreAction, onReload, onSaved }: {
  captain: CaptainLineups; fixture: CaptainFixture; scored: boolean; actor: string; scopeSignal: AbortSignal;
  scoreAction: ReactNode;
  onReload: (signal: AbortSignal) => Promise<CaptainFixture | null>; onSaved: (fixture: CaptainFixture) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [draft, setDraft] = useState<[string, string][]>([]);
  const [reviewed, setReviewed] = useState<[string, string][] | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const operation = useRef<AbortController | null>(null);

  useEffect(() => () => operation.current?.abort(), []);

  const editable = canEdit(fixture, scored);
  const names = new Map(captain.roster.map(player => [player.id, player.name]));
  const savedPairs = editable ? reviewed : fixture.pairs;
  const previousPairs = opened && !fixture.pairs ? captain.fixtures
    .filter(previous => previous.pairs && Date.parse(previous.startsAt) < Date.parse(fixture.startsAt))
    .sort((first, second) => Date.parse(second.startsAt) - Date.parse(first.startsAt))[0]?.pairs : null;
  const draftTemplate = fixture.pairs ?? previousPairs;
  const canCopy = draftTemplate?.some(([first, second], game) => draft[game]?.[0] !== first || draft[game]?.[1] !== second);

  const open = () => {
    if (scopeSignal.aborted) return;
    setDraft(fixture.pairs ?? Array.from({ length: captain.gamesPerFixture }, () => ['', '']));
    setReviewed(null);
    setStatus('');
    if (!needsReload) setError('');
    setOpened(true);
  };
  const updatePlayer = (game: number, position: number, id: string) => {
    setDraft(pairs => pairs.map(([first, second], index) => index !== game ? [first, second]
      : position === 0 ? [id, second] : [first, id]));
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
    } finally {
      scopeSignal.removeEventListener('abort', abort);
      operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const send = () => {
    if (scopeSignal.aborted || operation.current || needsReload) return;
    if (!canEdit(fixture, scored)) {
      setReviewed(null);
      setStatus('Line-ups are closed for this fixture.');
      return;
    }
    if (!reviewed) {
      try {
        setReviewed(reviewCaptainPairs(draft, captain.roster, captain.gamesPerFixture));
        setError('');
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : 'Choose two players for each game.');
      }
      return;
    }
    void run(async signal => {
      try {
        const saved = await saveCaptainLineup(supabase, captain, fixture, reviewed, actor, signal);
        if (!signal.aborted) {
          onSaved(saved);
          setStatus('Line-up submitted.');
          setOpened(false);
        }
      } catch (failure) {
        if (!signal.aborted) {
          setNeedsReload(true);
          setError(failure instanceof CaptainLineupConflict ? 'The saved line-up changed. Reload before submitting.'
            : 'Could not confirm your submission. Reload the saved line-up to check its status.');
        }
      }
    });
  };
  const reload = () => void run(async signal => {
    try {
      const fresh = await onReload(signal);
      if (!signal.aborted && fresh) {
        setReviewed(null);
        setNeedsReload(false);
        setError('');
        setStatus(canEdit(fresh, scored) ? 'Saved line-up refreshed. Review your choices before submitting.' : 'Line-ups are closed for this fixture.');
      }
    } catch {
      if (!signal.aborted) setError('Could not reload the saved line-up. Try again.');
    }
  });
  const close = () => setOpened(false);

  return <>{scoreAction}<View style={styles.lineup}>
    {!opened ? <>
      {!!status && <Text accessibilityLiveRegion="polite" style={styles.detail}>{status}</Text>}
      {(editable || fixture.pairs) ? <ActionButton secondary disabled={busy} label={editable
        ? fixture.pairs ? 'Edit captain line-up' : 'Choose captain line-up' : 'View captain line-up'} onPress={open} />
        : <Text style={styles.detail}>Captain line-ups closed.</Text>}
    </> : <>
      <Text accessibilityRole="header" style={styles.title}>{editable
        ? reviewed ? 'Review line-up' : 'Choose your line-up' : 'Your saved line-up'}</Text>
      <Text style={styles.detail}>{captain.teamName} vs {fixture.opponentName} · Round {fixture.round}</Text>
      <Text style={styles.detail}>{drawMatchWhen(fixture.startsAt)} · {fixture.court}</Text>
      {editable && !reviewed && !needsReload && canCopy && draftTemplate && <ActionButton
        label={fixture.pairs ? 'Use saved pairs' : 'Use previous line-up'} secondary disabled={busy}
        onPress={() => { setDraft(draftTemplate); setError(''); }} />}
      {editable && !reviewed ? draft.map(([first, second], game) => <View key={game} style={styles.stack}>
        <Text accessibilityRole="header" style={styles.title}>Game {game + 1}</Text>
        {([0, 1] as const).map(position => <SelectField key={position} searchable presentation="dialog"
          label={`Game ${game + 1}, player ${position + 1}`} placeholder="Choose player" disabled={busy || needsReload}
          value={position === 0 ? first : second} onChange={id => updatePlayer(game, position, id)}
          options={captain.roster.filter(player => player.id !== (position === 0 ? second : first))
            .map(player => ({ value: player.id, label: player.name }))} />)}
      </View>) : savedPairs?.length ? savedPairs.map(([first, second], index) => <View key={index} style={styles.stack}>
        <Text accessibilityRole="header" style={styles.title}>Game {index + 1}</Text>
        <Text style={styles.detail}>{names.get(first)} / {names.get(second)}</Text>
      </View>) : <Text style={styles.detail}>No line-up was submitted.</Text>}
      {!!status && <Text accessibilityLiveRegion="polite" style={styles.detail}>{status}</Text>}
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {needsReload ? <ActionButton label="Reload saved line-up" busy={busy} onPress={reload} /> : editable && <>
        <ActionButton label={reviewed ? 'Submit line-up' : 'Review line-up'} onPress={send} busy={busy} />
        {reviewed && <ActionButton label="Edit selection" onPress={() => setReviewed(null)} disabled={busy} secondary />}
      </>}
      <ActionButton label={editable ? 'Cancel' : 'Close line-up'} secondary disabled={busy} onPress={close} />
    </>}
  </View></>;
}

const styles = StyleSheet.create({
  lineup: { borderTopWidth: 1, borderColor: brand.edge, paddingTop: 10, gap: 10 },
  stack: { gap: 6 },
  title: { fontSize: 14, fontWeight: '700', color: brand.premium },
  detail: { fontSize: 13, lineHeight: 19, color: brand.muted },
  error: { fontSize: 13, lineHeight: 19, color: brand.danger },
});
