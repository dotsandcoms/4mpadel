import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import SearchableDropdown from '../../components/SearchableDropdown';
import NativeAwardProfileLink from './NativeAwardProfileLink.jsx';
import { missingNativeAwardProfiles } from './nativeAwardProfileLink.js';
import { loadNativeDrawRanking, saveNativeDrawRanking } from './nativeDrawOperations.js';
import { groupUnselectedAwardRules, reviewedAwardDetails } from './nativeDrawRanking.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const countAwards = count => `${count} ${count === 1 ? 'player' : 'players'}`;
const sameChoices = (left, right) => Object.keys(left).length === Object.keys(right).length
  && Object.entries(left).every(([entryId, rule]) => right[entryId] === rule);

export default function NativeDrawRankingReview({ client, event, draw, session, scopeId, overrides, setOverrides, onReview, onProfileLinked }) {
  const [stored, setStored] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [groupNotice, setGroupNotice] = useState('');
  const [initialOverrides] = useState(overrides);
  const operation = useRef(null);
  const heading = useRef(null);
  const reviewButton = useRef(null);
  const userId = session?.user?.id;

  const load = useCallback(async (choices, showReview) => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    const isCurrent = () => operation.current === controller && !controller.signal.aborted;
    setError('');
    setBusy(true);
    try {
      const proposal = await loadNativeDrawRanking({ client, event, draw, overrides: choices, expectedUserId: userId, scopeId, signal: controller.signal, isCurrent });
      if (!isCurrent()) return;
      setStored({ proposal, choices });
      if (proposal.state === 'ready') showReview?.(proposal);
    } catch (issue) {
      if (isCurrent()) setError(issue.message || 'Could not review ranking points.');
    } finally {
      if (isCurrent()) {
        operation.current = null;
        setBusy(false);
      }
    }
  }, [client, draw, event, scopeId, userId]);

  useEffect(() => {
    void load(initialOverrides);
    return () => {
      operation.current?.abort();
      operation.current = null;
    };
  }, [initialOverrides, load]);

  const proposal = stored?.proposal;
  const missingProfiles = useMemo(() => missingNativeAwardProfiles(proposal?.rows), [proposal?.rows]);
  const canLinkProfiles = scopeId === 'all' && Boolean(userId) && missingProfiles.length > 0;
  const manual = proposal?.rows.filter(row => row.requiresManualPlacement) || [];
  const choices = Object.fromEntries(manual.filter(row => row.overrideRules.some(rule => rule.round_code === overrides[row.entry_id]))
    .map(row => [row.entry_id, overrides[row.entry_id]]));
  const groups = groupUnselectedAwardRules(manual, choices);
  const manualChoicesComplete = Object.keys(choices).length === manual.length;
  const canReview = missingProfiles.length === 0 && manualChoicesComplete && (proposal?.state === 'ready'
    || manual.length > 0 && !sameChoices(choices, stored.choices));
  const openReview = proposal => {
    const count = reviewedAwardDetails(proposal.rows).length;
    onReview({ type: 'rank', proposal, heading: 'Review ranking awards', summary: `${countAwards(count)} will receive points.` });
  };
  const review = () => {
    if (busy || error || !canReview) return;
    if (proposal.state === 'ready' && sameChoices(choices, stored.choices)) openReview(proposal);
    else void load(choices, openReview);
  };
  const reload = () => {
    setStored(null);
    setOverrides({});
    setGroupNotice('');
    void load({});
  };
  const refreshAfterLink = linked => {
    setStored(null);
    setGroupNotice(linked ? 'Profile linked. Review the points for this division.' : '');
    if (linked) onProfileLinked?.();
    heading.current?.focus();
    void load(choices);
  };
  const applyGroup = group => {
    setOverrides(current => ({ ...current, ...Object.fromEntries(group.entries.map(id => [id, group.rule.round_code])) }));
    setGroupNotice(`${group.rule.round_label} selected for ${group.entries.length} teams.`);
    requestAnimationFrame(() => (reviewButton.current || heading.current)?.focus());
  };

  return <section className="ap-draw-announcements" aria-label="Final placements and points">
    <h3 ref={heading} tabIndex={-1}>Final placements and points</h3>
    {busy && <p role="status">Checking final placements and recorded points…</p>}
    {error && <><p role="alert">{error}</p><button type="button" className="ap-secondary" disabled={busy} onClick={reload}>Reload ranking points</button></>}
    {proposal?.existing.length > 0 && <section>
      <h4>Recorded awards</h4>
      <ul className="ap-native-court-review">
        {proposal.existing.map(receipt => <li key={receipt.id}>
          <strong>{receipt.name} (awarded) · {receipt.points} recorded points</strong>
          {receipt.placement && <p>Recorded draw placement · {receipt.placement}</p>}
          {receipt.rule ? <p>Recorded points rule · {receipt.rule}</p>
            : receipt.roundCode && <p>Recorded rule code · {receipt.roundCode}</p>}
        </li>)}
      </ul>
    </section>}
    {groups.map(group => <div key={group.key}>
      <p><strong>{group.low === group.high ? `Place ${group.low}` : `Places ${group.low}–${group.high}`}</strong> · {group.rule.round_label} · {group.rule.points} points per player</p>
      <button type="button" className="ap-secondary" disabled={busy || Boolean(error)} onClick={() => applyGroup(group)}>Apply rule to {group.entries.length} teams</button>
    </div>)}
    {groupNotice && <p role="status">{groupNotice}</p>}
    {proposal?.rows.length > 0 && <ol className="ap-native-court-review">
      {proposal.rows.map(row => {
        const selected = choices[row.entry_id] || '';
        const rule = !row.requiresManualPlacement || row.selectedRoundCode === selected ? row.pointsRule : null;
        return <li key={row.entry_id}>
          <strong>{row.entry.team_name}</strong>
          <p>Draw placement · {row.placement}</p>
          <p>{rule ? `${rule.points} proposed points per player · ${rule.round_label}` : 'Needs review'} · {row.players.map(player => player.name).join(' · ')}</p>
          {row.requiresManualPlacement && !rule && row.note && <p>{row.note}</p>}
          {row.requiresManualPlacement && row.overrideRules.length > 0 && <label>Points rule for {row.entry.team_name}
            <SearchableDropdown value={selected} disabled={busy} onChange={event => {
              const value = event.target.value;
              setGroupNotice('');
              setOverrides(old => ({ ...old, [row.entry_id]: value }));
            }}>
              <option value="">Choose a points rule</option>
              {row.overrideRules.map(rule => <option key={rule.round_code} value={rule.round_code}>{rule.round_label} · {rule.points} points</option>)}
            </SearchableDropdown>
          </label>}
        </li>;
      })}
    </ol>}
    {proposal?.issue && <p role="status">{proposal.issue}</p>}
    {canLinkProfiles && !error && !busy && <NativeAwardProfileLink key={JSON.stringify([event.id, draw.id, draw.division_id, userId, missingProfiles])}
      client={client} event={event} draw={draw} userId={userId} scopeId={scopeId} missing={missingProfiles}
      onLinked={() => refreshAfterLink(true)} onReload={() => refreshAfterLink(false)} />}

    {proposal?.state === 'recorded' && <p>Points for these players are already recorded.</p>}
    {canReview && <button type="button" ref={reviewButton} className="ap-secondary" disabled={busy || Boolean(error)} onClick={review}>Review points to award</button>}
  </section>;
}

export function NativeDrawRankingDialog({ client, event, draw, division, session, scopeId, onClose }) {
  const title = useId();
  const [overrides, setOverrides] = useState({});
  const [review, setReview] = useState(null);
  const [stale, setStale] = useState('');
  const profileChanged = useRef(false);
  const { bindDialog, close, run, busy, result, error } = useEventOperation({
    client, event, session, scopeId, onClose: outcome => onClose?.({ refresh: outcome.refresh || profileChanged.current }),
  });

  const award = formEvent => {
    formEvent.preventDefault();
    if (!review || stale) return;
    run(checks => saveNativeDrawRanking({
      client, event, draw, operation: review, expectedUserId: session?.user?.id, scopeId, ...checks,
    }, setStale));
  };
  const back = () => {
    if (stale) setOverrides({});
    setStale('');
    setReview(null);
  };

  return <dialog ref={bindDialog} className="ap-payment-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <div><p>{event.event_name} · {division.name}</p><h2 id={title}>Ranking points</h2></div>
      <button type="button" className="ap-icon-button" disabled={busy} aria-label="Close ranking points" onClick={close}>×</button>
    </header>
    <form onSubmit={award}>
      {result ? <NativeDrawAwardsSaved receipt={result} /> : review ? <section className="ap-draw-announcements">
        <h3>{review.heading}</h3>
        <p>{review.summary}</p>
        <NativeDrawAwardReceiptReview rows={reviewedAwardDetails(review.proposal.rows)} />
        {(stale || error) && <p role="alert">{stale || error}</p>}
      </section> : <NativeDrawRankingReview client={client} event={event} draw={draw} session={session} scopeId={scopeId}
        overrides={overrides} setOverrides={setOverrides} onReview={setReview}
        onProfileLinked={() => { profileChanged.current = true; }} />}
      <footer>
        {review && !result && <button type="button" className="ap-secondary" disabled={busy || Boolean(error)} onClick={back}>{stale ? 'Reload points review' : 'Back'}</button>}
        <button type="button" className="ap-secondary" onClick={close} disabled={busy}>{result ? 'Done' : 'Close'}</button>
        {review && !result && <button type="submit" className="ap-primary" disabled={busy || Boolean(error || stale)}>{busy ? 'Saving…' : 'Award ranking points'}</button>}
      </footer>
    </form>
  </dialog>;
}

export function NativeDrawAwardReceiptReview({ rows, recorded = false }) {
  return <ol className="ap-native-court-review">{rows.map(row => <li key={row.playerId}>
    <strong>{row.name}</strong><p>Draw placement · {row.placement}</p>
    <p>Points rule · {row.rule}</p><p>{row.points} {recorded ? 'recorded points' : 'points'}</p>
  </li>)}</ol>;
}

export function NativeDrawAwardsSaved({ receipt }) {
  return <section aria-label="Recorded ranking awards">
    <p role="status">{receipt.awardCount} {receipt.awardCount === 1 ? 'player award' : 'player awards'} recorded.</p>
    <NativeDrawAwardReceiptReview rows={receipt.awards} recorded />
  </section>;
}
