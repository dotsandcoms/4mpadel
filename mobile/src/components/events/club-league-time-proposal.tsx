import { useEffect, useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import type { ClubLeagueFixture } from '@/lib/club-league-publication';
import { ClubTimeProposalDateError, clubProposalFields, clubProposalStart, clubProposalTime, clubTimeProposalStatus, readClubTimeProposals,
  saveClubTimeProposal, type ClubTimeProposal, type ClubTimeProposals } from '@/lib/club-league-time-proposals';
import { supabase } from '@/lib/supabase';
import { lightBrand as brand } from '@/theme/tokens';
import { ActionButton } from './event-ui';
import { EventText as Text } from './website-ui';

type PlayerScope = { actor: string; controller: AbortController };
type TimeRead = { controller: AbortController; scope: PlayerScope; publicRevision: number; data: ClubTimeProposals | null; failed: boolean };
type TimeAction = 'propose' | 'agree';
type MatchReview = { action: TimeAction; startsAt: string; revision: number };

export function useClubTimeActions(eventId: string, round: number | null, publicRevision: number, scope: PlayerScope | null,
  onRefreshPublic?: () => void) {
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<TimeRead | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!round || !scope || scope.controller.signal.aborted) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    active.current = controller;
    scope.controller.signal.addEventListener('abort', abort, { once: true });
    void readClubTimeProposals(supabase, eventId, scope.actor, controller.signal)
      .then(data => {
        if (!controller.signal.aborted && active.current === controller) setRead({ controller, scope, publicRevision, data, failed: false });
      })
      .catch(() => {
        if (!controller.signal.aborted && active.current === controller) setRead({ controller, scope, publicRevision, data: null, failed: true });
      });
    return () => {
      abort();
      if (active.current === controller) active.current = null;
      scope.controller.signal.removeEventListener('abort', abort);
    };
  }, [eventId, round, publicRevision, scope, attempt]);

  const retry = () => {
    active.current?.abort();
    setRead(null);
    setAttempt(value => value + 1);
  };
  const current = read?.scope === scope && read.publicRevision === publicRevision && read.controller === active.current
    && !read.controller.signal.aborted ? read : null;
  const eligible = current?.data?.eventId === eventId && current.data.round !== null ? current.data : null;
  const changed = !!eligible && (eligible.round !== round || eligible.seasonRevision !== publicRevision);
  const receipt = changed ? null : eligible;
  const timeNotice = changed ? <View style={styles.block}>
    <Text accessibilityRole="alert" style={styles.error}>The published fixtures changed.</Text>
    {onRefreshPublic ? <ActionButton label="Refresh fixtures" secondary onPress={onRefreshPublic} />
      : <Text style={styles.detail}>Pull down to refresh the fixtures.</Text>}
  </View> : current?.failed ? <View style={styles.block}>
    <Text accessibilityRole="alert" style={styles.error}>Could not check match-time proposals.</Text>
    <ActionButton label="Retry match times" secondary onPress={retry} />
  </View> : null;
  const timeAction = (fixture: ClubLeagueFixture) => {
    if (!scope || !current || !receipt || !round || fixture.status !== 'unplayed') return null;
    const row = receipt.fixtures.find(item => item.fixtureId === fixture.id);
    if (!row) return null;
    return <FixtureTimeProposal key={scope.actor + ':' + receipt.seasonRevision + ':' + fixture.id}
      proposal={row.proposal} revision={row.revision} bookedAt={fixture.startsAt}
      scopeSignal={current.controller.signal} onReload={retry} onSave={async (review, signal) => {
        const { proposal } = await saveClubTimeProposal(supabase, eventId, scope.actor, round, receipt.seasonRevision,
          fixture.id, review.revision, review.action, review.action === 'agree' ? null : review.startsAt, signal);
        if (signal.aborted || current.controller.signal.aborted || active.current !== current.controller) return;
        if (Date.parse(proposal.startsAt) !== Date.parse(review.startsAt)) {
          throw new Error('Reload the match time to check whether your response was saved.');
        }
        setRead(previous => previous?.controller === current.controller && previous.data ? {
          ...previous,
          data: { ...previous.data, fixtures: previous.data.fixtures.map(item => item.fixtureId === fixture.id
            ? { ...item, revision: proposal.revision, proposal } : item) },
        } : previous);
      }} />;
  };
  return { timeAction, timeNotice };
}

const dateInput = (value: string) => {
  const digits = value.replace(/\D/g, '').slice(0, 8);
  return [digits.slice(0, 4), digits.slice(4, 6), digits.slice(6)].filter(Boolean).join('-');
};
const timeInput = (value: string) => {
  const digits = value.replace(/\D/g, '').slice(0, 4);
  return [digits.slice(0, 2), digits.slice(2)].filter(Boolean).join(':');
};

function FixtureTimeProposal({ proposal, revision, bookedAt, scopeSignal, onReload, onSave }: {
  proposal: ClubTimeProposal | null;
  revision: number;
  bookedAt?: string;
  scopeSignal: AbortSignal;
  onReload: () => void;
  onSave: (review: MatchReview, signal: AbortSignal) => Promise<void>;
}) {
  const [draft, setDraft] = useState<{ date: string; time: string } | null>(null);
  const [review, setReview] = useState<MatchReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [error, setError] = useState('');
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  const canAgree = proposal?.status === 'pending' && !proposal.fromMySide;
  const open = () => {
    if (scopeSignal.aborted || operation.current || needsReload) return;
    setError('');
    setReview(null);
    setDraft(clubProposalFields(proposal?.startsAt ?? bookedAt ?? ''));
  };
  const reviewTime = () => {
    if (!draft || scopeSignal.aborted) return;
    const startsAt = clubProposalStart(draft.date, draft.time);
    if (!startsAt) { setError('Enter a valid date and 24-hour South African time.'); return; }
    setError('');
    setReview({ action: 'propose', startsAt, revision });
  };
  const reviewOpponents = () => {
    if (scopeSignal.aborted || !canAgree || !proposal || needsReload) return;
    setError('');
    setReview({ action: 'agree', startsAt: proposal.startsAt, revision });
  };
  const cancel = () => {
    setDraft(null);
    setReview(null);
    setError('');
  };
  const send = async () => {
    if (scopeSignal.aborted || operation.current || needsReload || !review) return;
    if (review.revision !== revision
      || (review.action === 'agree' && (!canAgree || proposal?.startsAt !== review.startsAt))) {
      setError('This proposed time changed. Reload the match time to review it again.');
      setNeedsReload(true);
      return;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    scopeSignal.addEventListener('abort', abort, { once: true });
    operation.current = controller;
    setBusy(true);
    try {
      await onSave(review, controller.signal);
      if (!controller.signal.aborted) cancel();
    } catch (failure) {
      if (!controller.signal.aborted) {
        if (failure instanceof ClubTimeProposalDateError) setReview(null);
        else setNeedsReload(true);
        setError(failure instanceof Error ? failure.message : 'Could not confirm your response. Reload the match time.');
      }
    } finally {
      scopeSignal.removeEventListener('abort', abort);
      operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return <View style={styles.block}>
    {proposal && <View accessibilityLiveRegion="polite">
      <Text style={styles.name}>{clubTimeProposalStatus(proposal)}</Text>
      <Text style={styles.detail}>{clubProposalTime(proposal.startsAt)}</Text>
    </View>}
    {needsReload ? <>
      <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
      <ActionButton label="Reload match time" secondary onPress={onReload} />
    </> : review ? <>
      <Text accessibilityRole="header" style={styles.name}>{review.action === 'agree' ? 'Review opponent time' : 'Review proposed time'}</Text>
      <Text style={styles.detail}>{clubProposalTime(review.startsAt)}</Text>
      <Text style={styles.detail}>The organiser handles the court booking separately.</Text>
      <ActionButton label={review.action === 'agree' ? 'Agree to this time' : 'Send time proposal'} busy={busy} onPress={() => void send()} />
      <ActionButton label={review.action === 'agree' ? 'Suggest another time' : 'Edit match time'}
        secondary disabled={busy} onPress={() => review.action === 'agree' ? open() : setReview(null)} />
      <ActionButton label="Cancel time review" secondary disabled={busy} onPress={cancel} />
    </> : draft ? <>
      <Text accessibilityRole="header" style={styles.name}>Suggest a match time</Text>
      <View style={styles.fields}>
        <View style={styles.field}><Text style={styles.detail}>Date</Text>
          <TextInput style={styles.input} value={draft.date} keyboardType="number-pad"
            accessibilityLabel="Match date (YYYY-MM-DD)" placeholder="YYYY-MM-DD" placeholderTextColor={brand.muted}
            onChangeText={value => { setDraft(current => current && { ...current, date: dateInput(value) }); setError(''); }} />
        </View>
        <View style={styles.field}><Text style={styles.detail}>Time (SAST)</Text>
          <TextInput style={styles.input} value={draft.time} keyboardType="number-pad"
            accessibilityLabel="Match time (24-hour SAST)" placeholder="HH:mm" placeholderTextColor={brand.muted}
            onChangeText={value => { setDraft(current => current && { ...current, time: timeInput(value) }); setError(''); }} />
        </View>
      </View>
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      <ActionButton label="Review proposed time" onPress={reviewTime} />
      <ActionButton label="Cancel time proposal" secondary onPress={cancel} />
    </> : <>
      {canAgree && <ActionButton label="Review opponent time" onPress={reviewOpponents} />}
      <ActionButton label={proposal || bookedAt ? 'Suggest another time' : 'Propose a time'} secondary onPress={open} />
    </>}
  </View>;
}

const styles = StyleSheet.create({
  block: { borderTopWidth: 1, borderColor: brand.edge, marginTop: 10, paddingTop: 10, gap: 8 },
  name: { color: brand.premium, fontSize: 15, fontWeight: '600' },
  detail: { color: brand.muted, fontSize: 13, lineHeight: 19 },
  fields: { flexDirection: 'row', gap: 8 },
  field: { flex: 1, gap: 4 },
  input: { minHeight: 46, borderWidth: 1, borderColor: brand.edge, borderRadius: 8, color: brand.premium, paddingHorizontal: 10, fontSize: 16 },
  error: { color: brand.danger, fontSize: 13, lineHeight: 19 },
});
