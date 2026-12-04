import { useEffect, useId, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { buildRankedinTournamentUrl } from '../../utils/rankedinLink.js';
import { confirmCompetitionHandover, readCompetitionHandoverHistory, reviewCompetitionHandover } from './calendarCompetitionHandover.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const handoverDate = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const eventDay = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'UTC' });
const rosterCount = new Intl.NumberFormat('en-ZA');
const sourceReasons = {
  draw_published: 'RankedIn already has a published draw for this tournament.',
  draw_exists: 'RankedIn already has a draw set up for this tournament.',
  schedule_exists: 'RankedIn already has matches or court times for this tournament.',
  results_exist: 'RankedIn already has results for this tournament.',
  source_started: 'The linked RankedIn tournament has started.',
  external_entries: 'RankedIn has registrations that need to be reconciled before the tournament moves.',
  roster_mismatch: 'The RankedIn roster has entries that need a matching 4M pair or a reviewed guest link.',
  identity_unverified: '4M could not verify the exact linked RankedIn tournament.',
  source_unavailable: 'RankedIn could not be reached. Check again when the source is available.',
  evidence_incomplete: 'RankedIn returned incomplete draw, schedule, results or registration information.',
};

function CheckedCompetitionSource({ check, afterConfirmation }) {
  const clear = check.state === 'clear';
  const label = clear ? 'Clear for handover' : check.state === 'blocked' ? 'Handover blocked' : 'Check unavailable';
  return <section className="cw-division" aria-label="Live RankedIn check">
    <h3>Live RankedIn check</h3>
    <p role="status"><strong>{label}</strong> · <time dateTime={check.checkedAt}>{handoverDate.format(new Date(check.checkedAt))} SAST</time></p>
    {check.roster && <p><strong>{rosterCount.format(check.roster.pairs)} RankedIn {check.roster.pairs === 1 ? 'pair' : 'pairs'} verified in 4M</strong>
      {check.roster.reviewedGuests > 0 && <> · {rosterCount.format(check.roster.reviewedGuests)} reviewed guest {check.roster.reviewedGuests === 1 ? 'link' : 'links'}</>}
    </p>}
    {!clear && <p>{afterConfirmation && '4M checked RankedIn again before moving the tournament. '}{sourceReasons[check.reason] || '4M needs a complete check of the linked RankedIn tournament.'}</p>}
    <a className="ap-secondary cw-handover-link" href={buildRankedinTournamentUrl(check.providerId)} target="_blank" rel="noreferrer">
      <span>Open RankedIn event #{check.providerId}</span> <ExternalLink size={15} aria-hidden="true" />
    </a>
  </section>;
}

function PreviousCompetitionSource({ receipt }) {
  return <section className="cw-division" aria-label="Historical competition source">
    <h3>Historical competition source</h3>
    <p>Moved to 4M on <time dateTime={receipt.handedOverAt}>{handoverDate.format(new Date(receipt.handedOverAt))} SAST</time>.</p>
    <a className="ap-secondary cw-handover-link" href={buildRankedinTournamentUrl(receipt.providerId)} target="_blank" rel="noreferrer">
      <span>Historical RankedIn event #{receipt.providerId}</span> <ExternalLink size={15} aria-hidden="true" />
    </a>
  </section>;
}

export function CalendarCompetitionHistory({ client, event, session, scopeId }) {
  const [receipt, setReceipt] = useState(null);
  const expectedUserId = session?.user?.id;
  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    readCompetitionHandoverHistory({ client, event, expectedUserId, scopeId, signal: controller.signal, isCurrent })
      .then(result => { if (isCurrent()) setReceipt(result.state === 'complete' ? result : null); })
      .catch(() => { if (isCurrent()) setReceipt(null); });
    return () => controller.abort();
  }, [client, event, expectedUserId, scopeId]);
  return receipt ? <PreviousCompetitionSource receipt={receipt} /> : null;
}

export default function CalendarCompetitionHandover({ client, event, session, scopeId, onCompareRoster, onClose }) {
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

  const current = result || review;
  const complete = current?.state === 'complete' ? current : null;
  const ready = current?.state === 'ready' && current.sourceCheck.state === 'clear';
  const canRetry = !result && (loadError || current?.sourceCheck && current.sourceCheck.state !== 'clear');
  function retry() {
    setReview(null);
    setLoadError('');
    setRestart(value => value + 1);
  }
  const confirm = submitEvent => {
    submitEvent.preventDefault();
    if (ready) run(checks => confirmCompetitionHandover({ client, event, expectedUserId, scopeId, review: current, ...checks }));
  };
  return <dialog ref={bindDialog} className="ap-payment-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>{review?.eventName || event.event_name}</p><h2 id={title}>Review move to 4M</h2></div>
      <button type="button" className="ap-icon-button" disabled={busy} aria-label="Close competition handover" onClick={close}>×</button>
    </header>
    <form onSubmit={confirm}>
      {!current && !loadError && <p role="status">Checking the Calendar event and current RankedIn records…</p>}
      {current?.state === 'ready' && <>
        <p><strong>Calendar #{current.eventId}</strong>{current.startDate && <> · <time dateTime={current.startDate}>{eventDay.format(new Date(current.startDate))}</time></>}</p>
        {ready && <p>4M will run the draw, schedule and results from this Calendar event using its existing entries and payments.</p>}
        <CheckedCompetitionSource check={current.sourceCheck} afterConfirmation={Boolean(result)} />
      </>}
      {current?.state === 'blocked' && <p role="status">{current.reason || 'This tournament is blocked from moving to 4M.'}</p>}
      {current?.state === 'unlinked' && <p role="status">{current.reason || 'This event has no active RankedIn competition source.'}</p>}
      {complete && <><p role="status">Draws, schedule and results now run from 4M.</p><PreviousCompetitionSource receipt={complete} /></>}
      {(loadError || error) && <p role="alert">{loadError || error}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{complete ? 'Done' : 'Back to source'}</button>
        {onCompareRoster && ['external_entries', 'roster_mismatch'].includes(current?.sourceCheck?.reason) && <button type="button" className="ap-secondary"
          disabled={busy} onClick={onCompareRoster}>Compare rosters</button>}
        {canRetry && <button type="button" className="ap-secondary" onClick={retry}>Review again</button>}
        {ready && <button type="submit" className="ap-primary" disabled={busy || Boolean(error)}>{busy ? 'Moving to 4M…' : 'Confirm move to 4M'}</button>}
      </footer>
    </form>
  </dialog>;
}
