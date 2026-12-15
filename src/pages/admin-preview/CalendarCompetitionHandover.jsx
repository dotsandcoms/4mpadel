import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink } from 'lucide-react';
import { buildRankedinTournamentUrl } from '../../utils/rankedinLink.admin.js';
import {
  CompetitionTransferChanged,
  confirmCompetitionHandover,
  confirmCompetitionRosterTransfer,
  readCompetitionHandoverHistory,
  reviewCompetitionHandover,
  reviewCompetitionRosterTransfer,
} from './calendarCompetitionHandover.js';
import { calendarRankedinId } from './calendarRecordActions.js';
import { eventPhase } from './calendarData.js';
import { maxRosterExportBytes, parseRankedinRosterExport } from './calendarCompetitionRosterExport.js';
import CalendarReceiptLinksDialog from './CalendarReceiptLinksDialog.jsx';
import CalendarPaidPairsDialog from './CalendarPaidPairsDialog.jsx';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';

const handoverDate = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const eventDay = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'UTC' });
const rosterCount = new Intl.NumberFormat('en-ZA');
const pairLabel = count => `${rosterCount.format(count)} ${count === 1 ? 'pair' : 'pairs'}`;
const closeRankedinSignupHelp = 'https://rankedin.ladesk.com/956648-210-Close-sign-in';
const sourceReasons = {
  registration_open: 'Sign-in is still open in RankedIn. Close it for the whole tournament, then review again.',
  registration_unverified: '4M could not verify that RankedIn sign-in is closed for every division.',
  registration_payment_review: 'Checkout or entry payments need review in 4M before registration can move.',
  registration_roster_review: 'Resolve the existing entries that are outside the verified RankedIn pairs before moving registration.',
  draw_published: 'RankedIn already has a published draw for this tournament.',
  draw_exists: 'RankedIn already has a draw set up for this tournament.',
  schedule_exists: 'RankedIn already has matches or court times for this tournament.',
  results_exist: 'RankedIn already has results for this tournament.',
  source_started: 'The linked RankedIn tournament has started.',
  external_entries: 'RankedIn has registrations that need to be reconciled before the tournament moves.',
  export_mismatch: 'The export does not match the current RankedIn players in each class. Download a fresh copy for this tournament and review it again.',
  roster_mismatch: 'The RankedIn roster has entries that need a matching 4M pair or a reviewed guest link.',
  identity_unverified: '4M could not verify the exact linked RankedIn tournament.',
  source_unavailable: 'RankedIn could not be reached. Check again when the source is available.',
  evidence_incomplete: 'RankedIn returned incomplete draw, schedule, results or registration information.',
};
const transferReasons = {
  ...sourceReasons,
  event_ineligible: 'This tournament is no longer eligible for pair transfer.',
  no_rankedin_pairs: 'RankedIn has no pairs to bring into 4M.',
  external_entries: '4M needs a complete RankedIn roster to verify which pairs can be transferred.',
};
const receiptReasons = {
  ...sourceReasons,
  event_ineligible: 'This tournament is no longer eligible for receipt linking.',
  no_rankedin_pairs: 'There are no verified RankedIn pairs to match to paid 4M entries.',
};
const handoverSteps = { transfer: RosterTransferDialog, receipts: CalendarReceiptLinksDialog, paidPairs: CalendarPaidPairsDialog };

function CheckedCompetitionSource({ check, afterConfirmation }) {
  const clear = check.state === 'clear';
  const label = clear ? 'Clear for handover' : check.state === 'blocked' ? 'Handover blocked' : 'Check unavailable';
  return <section className="cw-division" aria-label="Live RankedIn check">
    <h3>Live RankedIn check</h3>
    <p role="status"><strong>{label}</strong> · <time dateTime={check.checkedAt}>{handoverDate.format(new Date(check.checkedAt))} SAST</time></p>
    {check.roster && <p><strong>{rosterCount.format(check.roster.pairs)} RankedIn {check.roster.pairs === 1 ? 'pair' : 'pairs'} verified in 4M</strong>
      {check.roster.reviewedGuests > 0 && <> · {rosterCount.format(check.roster.reviewedGuests)} reviewed guest {check.roster.reviewedGuests === 1 ? 'link' : 'links'}</>}
    </p>}
    {check.roster?.exportDigest && <p>4M verified the players list export against RankedIn’s current roster in every class.</p>}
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

function needsRegistrationReview(receipt, event) {
  if (receipt.registrationSource !== 'rankedin' || eventPhase(event) !== 'Upcoming') return false;
  const closingTime = Date.parse(event.registration_closes_at);
  return !Number.isFinite(closingTime) || closingTime <= Date.now();
}

function HandoverNextActions({ eventManagerHref, reviewRegistration }) {
  if (!eventManagerHref) return null;
  return <>
    <Link className="ap-primary" to={`${eventManagerHref}&tab=draws`}>Open 4M draws</Link>
    {reviewRegistration && <Link className="ap-secondary cw-handover-link" to={`${eventManagerHref}&action=registration-settings`}>Review 4M registration settings</Link>}
  </>;
}

export function CalendarCompetitionHistory({ client, event, session, scopeId, eventManagerHref }) {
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
  return receipt ? <>
    {eventManagerHref && <div className="cw-actions">
      <HandoverNextActions eventManagerHref={eventManagerHref} reviewRegistration={needsRegistrationReview(receipt, event)} />
    </div>}
    <PreviousCompetitionSource receipt={receipt} />
  </> : null;
}

function RosterExportReview({ disabled, providerId, onReview }) {
  const title = useId();
  const instructions = useId();
  const errorId = useId();
  const readRequest = useRef(null);
  const [exportState, setExportState] = useState({});
  const [attested, setAttested] = useState(false);
  const rosterExport = exportState.rosterExport;
  const membershipCount = rosterExport?.classes.reduce((total, rosterClass) => total + rosterClass.players.length, 0);

  useEffect(() => () => { readRequest.current = null; }, []);

  async function chooseFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    const request = {};
    readRequest.current = request;
    setAttested(false);
    if (file.size > maxRosterExportBytes) {
      setExportState({ error: 'Choose a CSV up to 5 MB.' });
      return;
    }
    setExportState({ reading: true });
    try {
      const text = await file.text();
      if (readRequest.current === request) setExportState({ rosterExport: parseRankedinRosterExport(text) });
    } catch (issue) {
      if (readRequest.current === request) {
        setExportState({ error: issue instanceof Error && !(issue instanceof DOMException)
          ? issue.message : 'The CSV could not be read. Select it again.' });
      }
    }
  }

  return <section className="cw-division cw-roster-export" aria-labelledby={title}>
    <h3 id={title}>Check a RankedIn players export</h3>
    <p id={instructions}>In RankedIn, open the tournament’s Players step and choose <strong>Download list of players</strong>. 4M uses only the player IDs and class names from the CSV.</p>
    <label>Players list CSV
      <input type="file" accept=".csv,text/csv" aria-describedby={exportState.error ? `${instructions} ${errorId}` : instructions}
        aria-invalid={Boolean(exportState.error)} disabled={disabled} onChange={chooseFile} />
    </label>
    {exportState.error && <p id={errorId} role="alert">{exportState.error}</p>}
    {exportState.reading && <p role="status">Reading players list…</p>}
    {rosterExport && <>
      <p role="status">{rosterCount.format(membershipCount)} player {membershipCount === 1 ? 'entry' : 'entries'} in {rosterCount.format(rosterExport.classes.length)} {rosterExport.classes.length === 1 ? 'class' : 'classes'}</p>
      <label className="cw-roster-export-attestation">
        <input type="checkbox" checked={attested} disabled={disabled} onChange={event => setAttested(event.target.checked)} />
        <span>This is the complete, current players export for RankedIn event #{providerId}.</span>
      </label>
      <div><button className="ap-secondary" type="button" disabled={!attested || disabled} onClick={() => onReview(rosterExport)}>Check export</button></div>
    </>}
  </section>;
}

export default function CalendarCompetitionHandover(props) {
  const { client, event, session, scopeId } = props;
  const userId = session?.user?.id;
  const accessToken = session?.access_token;
  const [identity, setIdentity] = useState({ client, event, userId, accessToken, scopeId, revision: 0 });
  if (identity.client !== client || identity.event !== event || identity.userId !== userId
    || identity.accessToken !== accessToken || identity.scopeId !== scopeId) {
    setIdentity({ client, event, userId, accessToken, scopeId, revision: identity.revision + 1 });
  }
  return <CompetitionHandoverFlow key={identity.revision} {...props} />;
}

function CompetitionHandoverFlow({ onClose, ...props }) {
  const [step, setStep] = useState(null);
  const [rosterExport, setRosterExport] = useState(null);
  const [handoverRevision, setHandoverRevision] = useState(0);
  const attemptedChange = useRef(false);
  const close = response => onClose({ refresh: response.refresh || attemptedChange.current });
  function openStep(name, membership) {
    setRosterExport(membership);
    setStep({ name, revision: 0 });
  }
  if (step) {
    const ReviewDialog = handoverSteps[step.name];
    return <ReviewDialog key={step.revision} {...props} rosterExport={rosterExport} blockedReasons={receiptReasons}
      onAttempt={() => { attemptedChange.current = true; }} onClose={close} onBack={() => setStep(null)}
      onReviewAgain={() => setStep(previous => ({ ...previous, revision: previous.revision + 1 }))} />;
  }
  return <CompetitionHandoverDialog key={handoverRevision} {...props} initialRosterExport={rosterExport} onClose={close}
    onRecheckAfterConfirmation={membership => {
      attemptedChange.current = true;
      setRosterExport(membership);
      setHandoverRevision(value => value + 1);
    }}
    onReviewTransfer={membership => openStep('transfer', membership)}
    onReviewPaidPairs={membership => openStep('paidPairs', membership)}
    onReviewReceiptLinks={membership => openStep('receipts', membership)} />;
}

function TransferablePairs({ review }) {
  const divisions = new Map();
  for (const entry of review.entries) {
    if (!divisions.has(entry.classId)) divisions.set(entry.classId, { name: entry.divisionName, entries: [] });
    divisions.get(entry.classId).entries.push(entry);
  }
  return <>
    <dl className="cw-transfer-summary" aria-label="Pair transfer totals">
      <div><dt>Ready to bring into 4M</dt><dd>{rosterCount.format(review.entries.length)}</dd></div>
      <div><dt>Already in 4M</dt><dd>{rosterCount.format(review.existing)}</dd></div>
      <div><dt>Need review</dt><dd>{rosterCount.format(review.blocked)}</dd></div>
    </dl>
    {review.entries.length > 0 ? <>
      <p>Both players in each new pair will have pending payment entries in 4M. Review any RankedIn payments before handover opens online checkout.</p>
      <div className="cw-transfer-pairs" aria-label="Pairs to bring into 4M">
        {[...divisions].map(([classId, division], index) => <details key={classId} className="cw-transfer-division" open={index === 0}>
          <summary><strong>{division.name}</strong> <span>· {pairLabel(division.entries.length)}</span></summary>
          <ul>{division.entries.map(entry => <li key={entry.entryId}>{entry.players.join(' / ')}</li>)}</ul>
        </details>)}
      </div>
    </> : <p role="status">There are no verified new pairs to bring into 4M.</p>}
  </>;
}

function RosterTransferDialog({ client, event, eventManagerHref, session, scopeId, rosterExport, onAttempt, onClose, onBack, onReviewAgain }) {
  const title = useId();
  const expectedUserId = session?.user?.id;
  const [review, setReview] = useState(null);
  const [loadError, setLoadError] = useState('');
  const { bindDialog, busy, error, result, close, run } = useEventOperation({ client, event, session, scopeId, onClose });

  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    const timer = setTimeout(() => {
      controller.abort();
      setLoadError('The pair transfer review timed out. Review it again.');
    }, 25_000);
    reviewCompetitionRosterTransfer({ client, event, expectedUserId, scopeId, rosterExport, signal: controller.signal, isCurrent })
      .then(response => { if (isCurrent()) setReview(response); })
      .catch(issue => { if (isCurrent()) setLoadError(issue.message || 'The pairs could not be reviewed.'); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, event, expectedUserId, scopeId, rosterExport]);

  const current = result || review;
  const completed = current?.state === 'complete';
  const ready = current?.state === 'ready' && current.entries.length > 0;
  const canReviewAgain = !error && (loadError || ['blocked', 'changed'].includes(current?.state));
  function confirm(submitEvent) {
    submitEvent.preventDefault();
    if (!ready) return;
    run(async checks => {
      try {
        return await confirmCompetitionRosterTransfer({ client, event, expectedUserId, scopeId, review, rosterExport, ...checks,
          onAttempt: () => { onAttempt(); checks.onAttempt(); } });
      } catch (issue) {
        if (issue instanceof CompetitionTransferChanged) return { state: 'changed', message: issue.message };
        throw issue;
      }
    });
  }

  return <dialog ref={bindDialog} className="ap-payment-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>{event.event_name}</p><h2 id={title}>Review pair transfer</h2></div>
      <button type="button" className="ap-icon-button" aria-label="Close pair transfer" disabled={busy} onClick={close}>×</button>
    </header>
    <form onSubmit={confirm}>
      {!current && !loadError && <p role="status">Checking RankedIn pairs against 4M entries…</p>}
      {current?.state === 'ready' && <TransferablePairs review={current} />}
      {current?.state === 'blocked' && <p role="status">{transferReasons[current.reason] || '4M could not verify the pairs for transfer.'}</p>}
      {current?.state === 'changed' && <p role="alert">{current.message}</p>}
      {completed && <div role="status">
        <p><strong>{pairLabel(current.transferred)} added to 4M.</strong></p>
        {current.remaining > 0 && <p>{pairLabel(current.remaining)} still {current.remaining === 1 ? 'needs' : 'need'} review before handover.</p>}
      </div>}
      {(loadError || error) && <p role="alert">{loadError || error}</p>}
      <footer>
        {completed && eventManagerHref && <Link className="ap-secondary" to={`${eventManagerHref}&tab=statement`}>Review payments</Link>}
        {error ? <button type="button" className="ap-secondary" onClick={close}>Back to source</button>
          : <button type="button" className={completed ? 'ap-primary' : 'ap-secondary'} disabled={busy} onClick={onBack}>
            {completed ? 'Recheck handover' : 'Back to handover'}
          </button>}
        {canReviewAgain && <button type="button" className="ap-secondary" onClick={onReviewAgain}>Review again</button>}
        {ready && <button type="submit" className="ap-primary" disabled={busy || Boolean(error)}>
          {busy ? 'Adding pairs…' : `Bring ${pairLabel(current.entries.length)} into 4M`}
        </button>}
      </footer>
    </form>
  </dialog>;
}

function CompetitionHandoverDialog({
  client, event, eventManagerHref, session, scopeId, initialRosterExport, onReviewTransfer, onReviewPaidPairs, onReviewReceiptLinks, onCompareRoster,
  onClose, onRecheckAfterConfirmation,
}) {
  const title = useId();
  const expectedUserId = session?.user?.id;
  const [review, setReview] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [request, setRequest] = useState({ rosterExport: initialRosterExport,
    providerId: initialRosterExport ? calendarRankedinId(event) : null });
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
    reviewCompetitionHandover({ client, event, expectedUserId, scopeId, signal: controller.signal, isCurrent, rosterExport: request.rosterExport })
      .then(response => { if (isCurrent()) setReview(response); })
      .catch(issue => { if (isCurrent()) setLoadError(issue.message || 'The competition source could not be reviewed.'); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, event, expectedUserId, scopeId, request]);

  const current = result || review;
  const complete = current?.state === 'complete' ? current : null;
  const reviewRegistration = complete && (result ? complete.registrationSource === 'rankedin' : needsRegistrationReview(complete, event));
  const external = event.is_manual !== true || current?.registrationSource === 'rankedin';
  const ready = current?.state === 'ready' && current.sourceCheck.state === 'clear';
  const check = current?.sourceCheck;
  const paymentReview = check?.reason === 'registration_payment_review';
  const localEntryReview = paymentReview || check?.reason === 'registration_roster_review';
  const canReviewReceiptLinks = external && (paymentReview || check?.registrationClosed
    && (check.roster || check.reason === 'roster_mismatch'));
  const canRetry = result ? localEntryReview : loadError || check && check.state !== 'clear';
  const canCheckExport = !result && (['external_entries', 'export_mismatch'].includes(check?.reason)
    || Boolean(request.rosterExport) && (!current || check?.reason === 'roster_mismatch'));
  function checkRoster(rosterExport = null) {
    setReview(null);
    setLoadError('');
    setRequest({ rosterExport, providerId: rosterExport ? current?.providerId || request.providerId : null });
  }
  const confirm = submitEvent => {
    submitEvent.preventDefault();
    if (ready) run(checks => confirmCompetitionHandover({ client, event, expectedUserId, scopeId, review: current,
      rosterExport: request.rosterExport, ...checks }));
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
        {ready && <p>{external
          ? '4M will take over registration, draws, scheduling and results for this event. Registration and online checkout will start closed so staff can review fees, payments and entry dates before reopening.'
          : '4M will run the draw, schedule and results from this Calendar event using its existing entries and payments.'}</p>}
        <CheckedCompetitionSource check={check} afterConfirmation={Boolean(result)} />
        {['registration_open', 'registration_unverified'].includes(check?.reason)
          && <p><a href={closeRankedinSignupHelp} target="_blank" rel="noreferrer">How to close RankedIn sign-in</a></p>}
      </>}
      {canCheckExport && <RosterExportReview disabled={busy || !current && !loadError}
        providerId={current?.providerId || request.providerId} onReview={checkRoster} />}
      {current?.state === 'blocked' && <p role="status">{current.reason || 'This tournament is blocked from moving to 4M.'}</p>}
      {current?.state === 'unlinked' && <p role="status">{current.reason || 'This event has no active RankedIn competition source.'}</p>}
      {complete && <>
        <p role="status">{external ? 'Registration, draws, schedule and results now run from 4M.'
          : 'Draws, schedule and results now run from 4M.'}{reviewRegistration && (result
            ? ' Registration is closed until you reopen it in Event details.' : ' Review registration settings in Event details.')}</p>
        <PreviousCompetitionSource receipt={complete} />
      </>}
      {(loadError || error) && <p role="alert">{loadError || error}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{complete ? 'Done' : 'Back to source'}</button>
        {complete && <HandoverNextActions eventManagerHref={eventManagerHref} reviewRegistration={reviewRegistration} />}
        {paymentReview && eventManagerHref && <>
          <Link className="ap-secondary" to={eventManagerHref} target="_blank" rel="noreferrer">Review imported participants</Link>
          <Link className="ap-secondary" to={`${eventManagerHref}&tab=statement`} target="_blank" rel="noreferrer">Open finance summary</Link>
        </>}
        {canReviewReceiptLinks && <button type="button" className={paymentReview ? 'ap-primary' : 'ap-secondary'}
          disabled={busy} onClick={() => onReviewReceiptLinks(request.rosterExport)}>Review receipt links</button>}
        {onCompareRoster && ['external_entries', 'roster_mismatch', 'export_mismatch', 'registration_roster_review'].includes(check?.reason) && <button type="button" className="ap-secondary"
          disabled={busy} onClick={onCompareRoster}>Compare rosters</button>}
        {canRetry && <button type="button" className="ap-secondary" onClick={() => {
          if (result) onRecheckAfterConfirmation(request.rosterExport);
          else checkRoster(localEntryReview ? request.rosterExport : null);
        }}>
          {request.rosterExport && !localEntryReview ? 'Check live roster again' : 'Review again'}
        </button>}
        {!result && check?.reason === 'roster_mismatch' && <button type="button" className="ap-primary"
          disabled={busy || Boolean(error)} onClick={() => onReviewTransfer(request.rosterExport)}>Review pair transfer</button>}
        {!result && external && check?.registrationClosed && check.reason === 'roster_mismatch'
          && <button type="button" className="ap-secondary" disabled={busy || Boolean(error)}
            onClick={() => onReviewPaidPairs(request.rosterExport)}>Review paid pairs</button>}
        {ready && <button type="submit" className="ap-primary" disabled={busy || Boolean(error)}>{busy ? 'Moving to 4M…' : 'Confirm move to 4M'}</button>}
      </footer>
    </form>
  </dialog>;
}
