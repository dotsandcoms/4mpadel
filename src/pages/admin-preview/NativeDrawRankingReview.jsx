import { useEffect, useId, useState } from 'react';
import SearchableDropdown from '../../components/SearchableDropdown';
import { loadNativeDrawRanking, saveNativeDrawOperation } from './nativeDrawOperations.js';
import { planNativeRankingAwards } from './nativeDrawRanking.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

export default function NativeDrawRankingReview({ client, event, draw, session, scopeId, overrides, setOverrides, onReview }) {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState('');
  const userId = session?.user?.id;
  useEffect(() => {
    const controller = new AbortController();
    loadNativeDrawRanking({ client, event, draw, expectedUserId: userId, scopeId, signal: controller.signal, isCurrent: () => !controller.signal.aborted })
      .then(review => { if (!controller.signal.aborted) setSnapshot(review); })
      .catch(issue => { if (!controller.signal.aborted) setError(issue.message); });
    return () => controller.abort();
  }, [client, event, draw, scopeId, userId]);

  if (error) return <p role="alert">{error}</p>;
  if (!snapshot) return <p role="status">Checking final placements and recorded points…</p>;
  const plan = planNativeRankingAwards(snapshot, overrides, new Date().toISOString());
  const review = () => {
    const awardedAt = new Date().toISOString();
    const { rows } = planNativeRankingAwards(snapshot, overrides, awardedAt);
    if (rows.length) onReview({
      type: 'rank', rows, overrides, awardedAt, heading: 'Review ranking awards',
      summary: rows.length + (rows.length === 1 ? ' player will receive points.' : ' players will receive points.'),
    });
  };

  return <section className="ap-draw-announcements" aria-label="Final placements and points">
    <h3>Final placements and points</h3>
    {plan.recorded.length > 0 && <section>
      <h4>Recorded awards</h4>
      <ul className="ap-native-court-review">
        {plan.recorded.map(receipt => <li key={receipt.id}>
          <strong>{receipt.name} (awarded) · {receipt.points} recorded points</strong>
          {receipt.placement && <p>Recorded draw placement · {receipt.placement}</p>}
          {receipt.rule ? <p>Recorded points rule · {receipt.rule}</p>
            : receipt.roundCode && <p>Recorded rule code · {receipt.roundCode}</p>}
        </li>)}
      </ul>
    </section>}
    {plan.proposals.length > 0 && <ol className="ap-native-court-review">
      {plan.proposals.map(proposal => <li key={proposal.entry_id}>
        <strong>{proposal.entry.team_name}</strong>
        <p>Draw placement · {proposal.placement}</p>
        <p>{proposal.pointsRule ? proposal.pointsRule.points + ' proposed points per player' : 'Needs review'} · {proposal.players.map(player => player.name).join(' · ')}</p>
        {proposal.requiresManualPlacement && <label>Points rule for {proposal.entry.team_name}
          <SearchableDropdown value={overrides[proposal.entry_id] || ''} onChange={event => { const value = event.target.value; setOverrides(old => ({ ...old, [proposal.entry_id]: value })); }}>
            <option value="">Choose a points rule</option>
            {snapshot.rules.map(rule => <option key={rule.id} value={rule.round_code}>{rule.round_label} · {rule.points} points</option>)}
          </SearchableDropdown>
        </label>}
      </li>)}
    </ol>}
    {plan.issue ? <p role="status">{plan.issue}</p> : plan.rows.length > 0
      ? <button type="button" className="ap-secondary" onClick={review}>Review points to award</button>
      : <p>Points for these players are already recorded.</p>}
  </section>;
}

export function NativeDrawRankingDialog({ client, event, draw, division, session, scopeId, onClose }) {
  const title = useId();
  const [overrides, setOverrides] = useState({});
  const [review, setReview] = useState(null);
  const { bindDialog, close, run, busy, result, error } = useEventOperation({ client, event, session, scopeId, onClose });

  const award = formEvent => {
    formEvent.preventDefault();
    if (!review) return;
    run(checks => saveNativeDrawOperation({
      client, event, draw, operation: review, expectedUserId: session?.user?.id, scopeId, ...checks,
    }));
  };

  return <dialog ref={bindDialog} className="ap-payment-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <div><p>{event.event_name} · {division.name}</p><h2 id={title}>Ranking points</h2></div>
      <button type="button" className="ap-icon-button" disabled={busy} aria-label="Close ranking points" onClick={close}>×</button>
    </header>
    <form onSubmit={award}>
      {result ? <p role="status">{result}</p> : review ? <section className="ap-draw-announcements">
        <h3>{review.heading}</h3>
        <p>{review.summary}</p>
        <NativeDrawAwardReceiptReview rows={review.rows} />
        {error && <p role="alert">{error}</p>}
      </section> : <NativeDrawRankingReview client={client} event={event} draw={draw} session={session} scopeId={scopeId}
        overrides={overrides} setOverrides={setOverrides} onReview={setReview} />}
      <footer>
        {review && !result && <button type="button" className="ap-secondary" disabled={busy || Boolean(error)} onClick={() => setReview(null)}>Back</button>}
        <button type="button" className="ap-secondary" onClick={close} disabled={busy}>{result ? 'Done' : 'Close'}</button>
        {review && !result && <button type="submit" className="ap-primary" disabled={busy || Boolean(error)}>{busy ? 'Saving…' : 'Award ranking points'}</button>}
      </footer>
    </form>
  </dialog>;
}

export function NativeDrawAwardReceiptReview({ rows }) {
  return <ol className="ap-native-court-review">{rows.map(row => {
    const { player_name: name, final_placement: placement, points_rule: rule } = row.config_snapshot;
    return <li key={row.player_id}>
      <strong>{name}</strong><p>Draw placement · {placement}</p>
      {rule?.selection === 'manual' && <p>Selected points rule · {rule.round_label}</p>}
      <p>{row.points} points</p>
    </li>;
  })}</ol>;
}
