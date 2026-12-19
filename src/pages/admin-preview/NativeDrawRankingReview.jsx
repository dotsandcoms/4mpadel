import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowRight, CircleCheck, Trophy, X } from 'lucide-react';
import SearchableDropdown from '../../components/SearchableDropdown';
import NativeAwardProfileLink from './NativeAwardProfileLink.jsx';
import { missingNativeAwardProfiles } from './nativeAwardProfileLink.js';
import { loadNativeDrawRanking, saveNativeDrawRanking } from './nativeDrawOperations.js';
import { groupUnselectedAwardRules, reviewedAwardDetails } from './nativeDrawRanking.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';
import './NativeDrawRankingReview.css';

const countAwards = count => `${count} ${count === 1 ? 'player' : 'players'}`;
const hasLinkedPlayer = row => row.players.some(player => player.id !== null);
const sameChoices = (left, right) => Object.keys(left).length === Object.keys(right).length
  && Object.entries(left).every(([entryId, rule]) => right[entryId] === rule);

function AwardTable({ teams = false, recorded = false, children }) {
  return <div className="ap-award-list">
    <table className={`ap-award-table${recorded ? ' is-recorded' : ''}`}
      aria-label={recorded ? 'Recorded awards' : 'Proposed awards'}>
      <thead><tr>
        <th scope="col">Place</th>
        <th scope="col">{teams ? 'Players' : 'Player'}</th>
        <th scope="col">{teams ? 'Points per player' : 'Points'}</th>
      </tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}

function AwardRow({ placement, name, team, rule, points, children }) {
  return <>
    <tr>
      <td><span className="ap-award-place" data-place={placement}>{placement || '—'}</span></td>
      <td>
        <strong>{name}</strong>
        {team && <span className="ap-award-detail">Team · {team}</span>}
        {rule && rule !== placement && <span className="ap-award-detail">Rule · {rule}</span>}
      </td>
      <td className="ap-award-points">{points ?? <span className="ap-award-pending">Needs review</span>}</td>
    </tr>
    {children && <tr><td colSpan={3} className="ap-award-choice">{children}</td></tr>}
  </>;
}

function TeamAward({ row, selected, disabled, onChange }) {
  const rule = !row.requiresManualPlacement || row.selectedRoundCode === selected ? row.pointsRule : null;
  const team = row.entry.team_name;
  // The server omits partners who already have an award from the list of recipients.
  const names = row.players.map(player => player.name.trim());
  const showTeam = team.trim().replace(/\s*\/\s*/g, ' / ') !== names.join(' / ');
  const canChoose = row.requiresManualPlacement && row.overrideRules.length > 0;
  const note = row.requiresManualPlacement && !rule && row.note;
  return <AwardRow placement={row.placement} team={showTeam && team} rule={rule?.round_label} points={rule?.points}
    name={names.map((name, index) => <span className="ap-award-player" key={index}>
      {index > 0 && <span className="ap-award-separator"> / </span>}{name}
    </span>)}>
    {(canChoose || note) && <>
      {note && <p>{note}</p>}
      {canChoose && <label>Points rule
        <SearchableDropdown aria-label={`Points rule for ${team}`} value={selected} disabled={disabled}
          onChange={event => onChange(event.target.value)}>
          <option value="">Choose a points rule</option>
          {row.overrideRules.map(rule => <option key={rule.round_code} value={rule.round_code}>{rule.round_label} · {rule.points} points</option>)}
        </SearchableDropdown>
      </label>}
    </>}
  </AwardRow>;
}

export default function NativeDrawRankingReview({ client, event, draw, session, scopeId, overrides, setOverrides, onReview, onProfileLinked, onClose }) {
  const [stored, setStored] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [groupNotice, setGroupNotice] = useState('');
  const [initialOverrides] = useState(overrides);
  const operation = useRef(null);
  const section = useRef(null);
  const reviewButton = useRef(null);
  const userId = session?.user?.id;

  const load = useCallback(async (choices, showReview, skipUnlinked = false) => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    const isCurrent = () => operation.current === controller && !controller.signal.aborted;
    setError('');
    setBusy(true);
    try {
      const proposal = await loadNativeDrawRanking({ client, event, draw, overrides: choices, skipUnlinked,
        expectedUserId: userId, scopeId, signal: controller.signal, isCurrent });
      if (!isCurrent()) return;
      if (skipUnlinked && proposal.state !== 'ready') {
        setGroupNotice(proposal.issue || 'No linked players are waiting for ranking points.');
        return;
      }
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
  const offerLinkedAwards = canLinkProfiles && proposal.rows.some(hasLinkedPlayer);
  const manual = proposal?.rows.filter(row => row.requiresManualPlacement) || [];
  const choices = Object.fromEntries(manual.filter(row => row.overrideRules.some(rule => rule.round_code === overrides[row.entry_id]))
    .map(row => [row.entry_id, overrides[row.entry_id]]));
  const groups = groupUnselectedAwardRules(manual, choices);
  const linkedManual = manual.filter(hasLinkedPlayer);
  const linkedChoices = Object.fromEntries(linkedManual.filter(row => choices[row.entry_id])
    .map(row => [row.entry_id, choices[row.entry_id]]));
  const manualChoicesComplete = Object.keys(choices).length === manual.length;
  const canReview = missingProfiles.length === 0 && manualChoicesComplete && (proposal?.state === 'ready'
    || manual.length > 0 && !sameChoices(choices, stored.choices));
  const openReview = proposal => {
    const count = reviewedAwardDetails(proposal.rows).length;
    const skipped = proposal.skippedProfiles?.length || 0;
    const summary = `${countAwards(count)} will receive points.`
      + (skipped ? ` ${countAwards(skipped)} will be skipped because they don’t have a linked 4M profile.` : '');
    onReview({ type: 'rank', proposal, heading: 'Review ranking awards', summary });
  };
  const review = () => {
    if (busy || error || !canReview) return;
    if (proposal.state === 'ready' && sameChoices(choices, stored.choices)) openReview(proposal);
    else void load(choices, openReview);
  };
  const reviewLinked = () => {
    setGroupNotice('');
    void load(linkedChoices, openReview, true);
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
    section.current?.scrollTo(0, 0);
    section.current?.focus();
    void load(choices);
  };
  const applyGroup = group => {
    setOverrides(current => ({ ...current, ...Object.fromEntries(group.entries.map(id => [id, group.rule.round_code])) }));
    setGroupNotice(`${group.rule.round_label} selected for ${group.entries.length} teams.`);
    requestAnimationFrame(() => (reviewButton.current || section.current)?.focus());
  };

  const action = (canReview || offerLinkedAwards) && <button type="button" ref={reviewButton} className="ap-primary"
    disabled={busy || Boolean(error) || (offerLinkedAwards && Object.keys(linkedChoices).length !== linkedManual.length)}
    onClick={offerLinkedAwards ? reviewLinked : review}>
    {offerLinkedAwards ? 'Award points to linked players' : 'Review points to award'} <ArrowRight size={16} aria-hidden="true" />
  </button>;
  const missingIssue = canLinkProfiles && proposal.issue?.startsWith('Link the 4M profiles before awarding points for ');
  const issue = missingIssue ? (offerLinkedAwards ? 'Players without a linked 4M profile will be skipped when you award points to linked players.'
    : 'Link a 4M profile to award points to any remaining players.') : proposal?.issue;
  return <>
    <section className="ap-awards" aria-label="Final placements and points" ref={section} tabIndex={onClose ? 0 : -1}>
      {busy && <p role="status">Checking final placements and recorded points…</p>}
      {error && <><p role="alert">{error}</p><button type="button" className="ap-secondary" disabled={busy} onClick={reload}>Reload ranking points</button></>}
      {proposal?.existing.length > 0 && <>
        <div className="ap-award-summary"><h3>Recorded awards</h3><span>{countAwards(proposal.existing.length)}</span></div>
        <NativeDrawAwardReceiptReview rows={proposal.existing} recorded />
      </>}
      {proposal?.rows.length > 0 && <div className="ap-award-summary">
        <h3>Proposed awards</h3>
        <span>{proposal.rows.length} {proposal.rows.length === 1 ? 'team' : 'teams'} · {countAwards(proposal.rows.reduce((sum, row) => sum + row.players.length, 0))}</span>
      </div>}
      {groups.map(group => <div key={group.key}>
        <p><strong>{group.low === group.high ? `Place ${group.low}` : `Places ${group.low}–${group.high}`}</strong> · {group.rule.round_label} · {group.rule.points} points per player</p>
        <button type="button" className="ap-secondary" disabled={busy || Boolean(error)} onClick={() => applyGroup(group)}>Apply rule to {group.entries.length} teams</button>
      </div>)}
      {groupNotice && <p role="status">{groupNotice}</p>}
      {proposal?.rows.length > 0 && <AwardTable teams>
        {proposal.rows.map(row => <TeamAward key={row.entry_id} row={row} selected={choices[row.entry_id] || ''} disabled={busy}
          onChange={value => {
            setGroupNotice('');
            setOverrides(old => ({ ...old, [row.entry_id]: value }));
          }} />)}
      </AwardTable>}
      {issue && <p role="status">{issue}</p>}
      {canLinkProfiles && !error && !busy && <NativeAwardProfileLink key={JSON.stringify([event.id, draw.id, draw.division_id, userId, missingProfiles])}
        client={client} event={event} draw={draw} userId={userId} scopeId={scopeId} missing={missingProfiles}
        onLinked={() => refreshAfterLink(true)} onReload={() => refreshAfterLink(false)} />}

      {proposal?.state === 'recorded' && !proposal.existing.length && <p>Points for these players are already recorded.</p>}
      {!onClose && action}
    </section>
    {onClose && <footer>
      <button type="button" className="ap-secondary" onClick={onClose}>Close</button>
      {action}
    </footer>}
  </>;
}

export function NativeDrawRankingDialog({ client, event, draw, division, session, scopeId, onClose }) {
  const title = useId();
  const titleRef = useRef(null);
  const [overrides, setOverrides] = useState({});
  const [review, setReview] = useState(null);
  const [stale, setStale] = useState('');
  const profileChanged = useRef(false);
  const { bindDialog, close, run, busy, result, error } = useEventOperation({
    client, event, session, scopeId, onClose: outcome => onClose?.({ refresh: outcome.refresh || profileChanged.current }),
  });

  useEffect(() => { titleRef.current?.focus(); }, [review, result]);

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

  return <dialog ref={bindDialog} className="ap-payment-dialog ap-ranking-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <span className="ap-ranking-icon"><Trophy size={22} aria-hidden="true" /></span>
      <div>
        <h2 id={title} ref={titleRef} tabIndex={-1}>Ranking points</h2>
        <p>{event.event_name}<span className="ap-award-separator"> · </span><span>{division.name}</span></p>
      </div>
      <button type="button" className="ap-icon-button" disabled={busy} aria-label="Close ranking points" onClick={close}><X size={20} /></button>
    </header>
    <form onSubmit={award}>
      {result ? <NativeDrawAwardsSaved receipt={result} /> : review ? <section className="ap-awards" aria-label={review.heading} tabIndex={0}>
        <div className="ap-award-summary"><h3>{review.heading}</h3><span>{review.summary}</span></div>
        <NativeDrawAwardReceiptReview rows={reviewedAwardDetails(review.proposal.rows)} />
      </section> : <NativeDrawRankingReview client={client} event={event} draw={draw} session={session} scopeId={scopeId}
        overrides={overrides} setOverrides={setOverrides} onReview={setReview} onClose={close}
        onProfileLinked={() => { profileChanged.current = true; }} />}
      {(result || review) && <footer>
        {(stale || error) && <p role="alert">{stale || error}</p>}
        {review && !result && <button type="button" className="ap-secondary" disabled={busy || Boolean(error)} onClick={back}>{stale ? 'Reload points review' : 'Back'}</button>}
        <button type="button" className={result ? 'ap-primary' : 'ap-secondary'} onClick={close} disabled={busy}>{result ? 'Done' : 'Close'}</button>
        {review && !result && <button type="submit" className="ap-primary" disabled={busy || Boolean(error || stale)}>{busy ? 'Saving…' : 'Award ranking points'}</button>}
      </footer>}
    </form>
  </dialog>;
}

// Receipts can arrive in player ID order. Keep equal placements in their original order.
const placeNumber = row => Number(row.placement?.match(/\d+/)?.[0] ?? Infinity);

export function NativeDrawAwardReceiptReview({ rows, recorded = false }) {
  const awards = recorded ? [...rows].sort((a, b) => placeNumber(a) - placeNumber(b)) : rows;
  return <AwardTable recorded={recorded}>
    {awards.map(row => <AwardRow key={row.id ?? row.playerId} placement={row.placement}
      name={row.name} rule={row.rule || row.roundCode} points={row.points} />)}
  </AwardTable>;
}

export function NativeDrawAwardsSaved({ receipt }) {
  return <section className="ap-awards" aria-label="Recorded ranking awards" tabIndex={0}>
    <p role="status" className="ap-award-success"><CircleCheck size={18} aria-hidden="true" />
      {receipt.awardCount} {receipt.awardCount === 1 ? 'player award' : 'player awards'} recorded.</p>
    <NativeDrawAwardReceiptReview rows={receipt.awards} recorded />
  </section>;
}
