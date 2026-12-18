import { useId, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { dateLabel } from './playersData.js';
import { publicParticipantTournament } from './eventParticipants.js';
import { signOffSettlement } from './settlementReview.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

export function ReviewDialog({ event, state, client, session, onClose }) {
  const title = useId();
  const { bindDialog, busy, error, result, close, run } = useEventOperation({ client, session, event, scopeId: 'all', onClose });
  const [results, setResults] = useState(false);
  const [points, setPoints] = useState(false);
  const publishing = state.profile_awards != null;
  const imported = !state.draws && publicParticipantTournament(event);
  const reviewLink = state.draws && !event.is_quick_event
    ? `/admin/tournaments?event=${event.id}&workspace=results` : `/admin/event?event=${event.id}`;
  return <dialog ref={bindDialog} className="ap-payment-dialog em-signoff" aria-labelledby={title}
    onCancel={e => { e.preventDefault(); close(); }}>
    <header><div><p>{event.event_name} · {dateLabel(event.end_date || event.start_date)}</p>
      <h2 id={title}>{publishing ? 'Finalise SAPA event' : 'SAPA tournament sign-off'}</h2></div>
      <button type="button" className="ap-icon-button" aria-label="Close sign-off" disabled={busy} onClick={close}>×</button></header>
    <form onSubmit={e => {
      e.preventDefault();
      if (results && points) run(checks => signOffSettlement({ client, session, event, state, ...checks }));
    }}>
      {result ? <p role="status">Signed off on {dateLabel(result.signed_at)}. {publishing && state.profile_awards > 0 && 'Event points are now visible on player profiles. '}No payment has been sent.</p> : <>
        <p>{state.draws ? `${state.matches} matches resolved. Review the final standings and points before approving payment.`
          : 'There is no saved 4M draw. Verify the official results and points with the organiser before signing off.'}</p>
        <a href={imported || reviewLink} target="_blank" rel="noopener noreferrer" className="ap-text-button">
          {imported ? 'Open RankedIn tournament' : state.draws && !event.is_quick_event ? 'Open tournament results' : 'Open event'} <ExternalLink size={15} /></a>
        <label><input type="checkbox" required checked={results} disabled={busy} onChange={e => setResults(e.target.checked)} />
          I checked all scores and final results.</label>
        <label><input type="checkbox" required checked={points} disabled={busy} onChange={e => setPoints(e.target.checked)} />
          I verified the SAPA ranking points allocation.</label>
        <p className="ap-payment-live-note">{publishing && <>{state.profile_awards} {state.profile_awards === 1 ? 'player award' : 'player awards'} will appear on public profiles. </>}Sign-off unlocks organiser payment. Finance records the bank transfer separately.</p>
        {error && <p role="alert">{error}</p>}
      </>}
      <footer><button type="button" className="ap-secondary" disabled={busy} onClick={close}>{result ? 'Done' : 'Cancel'}</button>
        {!result && <button className="ap-primary" disabled={busy || !!error || !points || !results || !state.review_key}>
          {busy ? 'Signing off…' : publishing ? 'Finalise SAPA event' : 'Sign off tournament'}</button>}</footer>
    </form>
  </dialog>;
}

export function EventStage({ stage, days }) {
  return <><span className={`ap-status ap-status--${stage === 'Live' || stage === 'Complete – Paid' ? 'positive' : stage === 'Upcoming' ? 'info' : stage === 'Cancelled' ? 'danger' : 'neutral'}`}>{stage}</span>
    {stage?.startsWith('Complete') && days != null && <small>{days === 0 ? 'Today' : `${days} ${days === 1 ? 'day' : 'days'} ago`}</small>}</>;
}

export default function EventSettlementAction({ row, go, client, session, refresh }) {
  const [review, setReview] = useState(null);
  const { event, state, action } = row;
  function open() {
    if (action.target === 'calendar') return go('calendar', { event });
    if (action.target === 'signoff') return setReview({ event, state });
    if (action.target === 'pay' && event.is_manual && event.organisation_id) return go('payouts', { event });
    if (action.target === 'results' && state.draws && !event.is_quick_event) return go('tournaments', { event, workspace: 'results' });
    go('event', { event, tab: ['pay', 'statement'].includes(action.target) ? 'statement' : undefined });
  }
  return <div className="em-settlement">
    {action.target ? <button type="button" onClick={open} aria-label={`${action.label} for ${event.event_name}`}>{action.label}</button>
      : <span className={action.label === 'Settled' ? 'em-paid' : ''}>{action.label}</span>}
    {action.detail && <small>{action.detail}</small>}
    {state?.signed_at && <small>Signed off {dateLabel(state.signed_at)}</small>}
    {review && <ReviewDialog {...review} client={client} session={session} onClose={outcome => {
      setReview(null);
      if (outcome.refresh) refresh();
    }} />}
  </div>;
}
