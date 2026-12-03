import { useEffect, useId, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { buildRankedinTournamentUrl } from '../../utils/rankedinLink.js';
import { confirmCompetitionHandover, reviewCompetitionHandover } from './calendarCompetitionHandover.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const handoverDate = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const eventDay = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'UTC' });

function PreviousCompetitionSource({ receipt }) {
  return <section className="cw-division" aria-label="Historical competition source">
    <h3>Historical competition source</h3>
    <p>Moved to 4M on <time dateTime={receipt.handedOverAt}>{handoverDate.format(new Date(receipt.handedOverAt))} SAST</time>.</p>
    <a className="ap-secondary" href={buildRankedinTournamentUrl(receipt.providerId)} target="_blank" rel="noreferrer">
      Historical RankedIn event #{receipt.providerId} <ExternalLink size={15} aria-hidden="true" />
    </a>
  </section>;
}

export function CalendarCompetitionHistory({ client, event, session, scopeId }) {
  const [receipt, setReceipt] = useState(null);
  const expectedUserId = session?.user?.id;
  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    reviewCompetitionHandover({ client, event, expectedUserId, scopeId, signal: controller.signal, isCurrent })
      .then(result => { if (isCurrent()) setReceipt(result.state === 'complete' ? result : null); })
      .catch(() => { if (isCurrent()) setReceipt(null); });
    return () => controller.abort();
  }, [client, event, expectedUserId, scopeId]);
  return receipt ? <PreviousCompetitionSource receipt={receipt} /> : null;
}

export default function CalendarCompetitionHandover({ client, event, session, scopeId, onClose }) {
  const title = useId();
  const expectedUserId = session?.user?.id;
  const [review, setReview] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [restart, setRestart] = useState(0);
  const { bindDialog, busy, error, result, close, run } = useEventOperation({ client, event, session, scopeId,
    onClose: response => onClose({ refresh: response.refresh || review?.state === 'complete' || review?.state === 'unlinked' }),
  });

  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    const timer = setTimeout(() => {
      controller.abort();
      setLoadError('The source check timed out. Review it again.');
    }, 25_000);
    reviewCompetitionHandover({ client, event, expectedUserId, scopeId, signal: controller.signal, isCurrent })
      .then(response => { if (isCurrent()) setReview(response); })
      .catch(issue => { if (isCurrent()) setLoadError(issue.message || 'The competition source could not be reviewed.'); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, event, expectedUserId, scopeId, restart]);

  const complete = result || (review?.state === 'complete' ? review : null);
  const ready = review?.state === 'ready' && !complete;
  const confirm = submitEvent => {
    submitEvent.preventDefault();
    if (ready) run(checks => confirmCompetitionHandover({ client, event, expectedUserId, scopeId, review, ...checks }));
  };
  return <dialog ref={bindDialog} className="ap-payment-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>{review?.eventName || event.event_name}</p><h2 id={title}>Review move to 4M</h2></div>
      <button type="button" className="ap-icon-button" disabled={busy} aria-label="Close competition handover" onClick={close}>×</button>
    </header>
    <form onSubmit={confirm}>
      {!review && !loadError && <p role="status">Checking the Calendar event and linked competition source…</p>}
      {ready && <>
        <p><strong>Calendar #{review.eventId}</strong>{review.startDate && <> · <time dateTime={review.startDate}>{eventDay.format(new Date(review.startDate))}</time></>}</p>
        <p>4M will host the draw, schedule and results for this tournament. Existing 4M entries, payments and archived records remain available.</p>
        <div>
          <p>Check RankedIn for any draws, schedules or results before confirming.</p>
          <a className="ap-secondary" href={buildRankedinTournamentUrl(review.providerId)} target="_blank" rel="noreferrer">
            Check RankedIn event #{review.providerId} <ExternalLink size={15} aria-hidden="true" />
          </a>
        </div>
      </>}
      {review?.state === 'blocked' && <p role="status">{review.reason || 'This tournament is blocked from moving to 4M.'}</p>}
      {review?.state === 'unlinked' && <p role="status">{review.reason || 'This event has no active RankedIn competition source.'}</p>}
      {complete && <><p role="status">Draws, schedule and results now run from 4M.</p><PreviousCompetitionSource receipt={complete} /></>}
      {(loadError || error) && <p role="alert">{loadError || error}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{complete ? 'Done' : 'Back to source'}</button>
        {loadError && <button type="button" className="ap-secondary" onClick={() => { setLoadError(''); setRestart(value => value + 1); }}>Review again</button>}
        {ready && <button type="submit" className="ap-primary" disabled={busy || Boolean(error)}>{busy ? 'Moving to 4M…' : 'Confirm move to 4M'}</button>}
      </footer>
    </form>
  </dialog>;
}
