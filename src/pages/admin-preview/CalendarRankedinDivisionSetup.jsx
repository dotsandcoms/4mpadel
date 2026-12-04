import { useEffect, useId, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { buildRankedinTournamentUrl } from '../../utils/rankedinLink.js';
import { confirmRankedinDivisionSetup, isDivisionSetupAction, reviewRankedinDivisionSetup } from './calendarRankedinDivisionSetup.js';
import { useEventOperation } from './useEventOperation.js';
import './EventPaymentDialog.css';
import './CalendarRankedinDivisionSetup.css';

const checkedTime = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const sourceBlocks = {
  source_started: 'The linked RankedIn tournament has already started.',
  source_canceled: 'The linked RankedIn tournament was cancelled.',
  results_exist: 'The linked RankedIn tournament already has results.',
  schedule_exists: 'The linked RankedIn tournament already has matches or court times.',
  draw_published: 'The linked RankedIn tournament already has a published draw.',
  draw_exists: 'The linked RankedIn tournament already has a draw set up.',
  unsupported_class_type: 'This tournament includes a class format outside fixed doubles pairs.',
  identity_unverified: '4M could not verify the exact linked RankedIn tournament.',
  evidence_incomplete: 'RankedIn returned incomplete information about the classes, draws, schedule or results.',
  source_unavailable: 'RankedIn could not be reached. Review the classes again when it is available.',
  event_ineligible: 'This Calendar event is no longer eligible for division setup.',
};
const rowStatus = {
  mapped: ['Linked', 'positive'],
  create: ['Create division', 'info'],
  link: ['Link division', 'info'],
  blocked: ['Needs review', 'warning'],
};

function DivisionSetupRow({ row, selected, disabled, onSelect }) {
  const id = useId();
  const actionable = isDivisionSetupAction(row.status);
  const [status, tone] = rowStatus[row.status];
  const detail = {
    mapped: `Linked to ${row.divisionName} in 4M.`,
    create: 'Create a 4M division with this name. Registration starts closed.',
    link: `Link to ${row.divisionName} in 4M.`,
    blocked: row.reason,
  }[row.status];
  return <li className={`cw-division-setup-row${actionable ? ' cw-division-setup-row--choice' : ''}`}>
    {actionable && <input id={id} type="checkbox" checked={selected} disabled={disabled}
      aria-describedby={`${id}-detail`} onChange={event => onSelect(row.classId, event.target.checked)} />}
    <div className="cw-division-setup-row-body">
      <div className="cw-division-setup-row-title">
        {actionable ? <label htmlFor={id}>{row.name}</label> : <strong>{row.name}</strong>}
        <span className={`ap-status ap-status--${tone}`}>{status}</span>
      </div>
      <p id={`${id}-detail`}>{detail}</p>
    </div>
  </li>;
}

function DivisionSetupDialog({ client, event, session, scopeId, onClose }) {
  const title = useId();
  const expectedUserId = session?.user?.id;
  const [review, setReview] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState([]);
  const [confirmed, setConfirmed] = useState(false);
  const { bindDialog, busy, error, result, close, run } = useEventOperation({
    client, event, session, scopeId, onClose, timeoutMs: 34_000,
  });

  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    const timer = setTimeout(() => {
      controller.abort();
      setLoadError('Checking the RankedIn classes timed out. Review again.');
    }, 31_000);
    reviewRankedinDivisionSetup({ client, event, expectedUserId, scopeId, signal: controller.signal, isCurrent })
      .then(response => {
        if (isCurrent()) {
          setReview(response);
          setSelected(response.classes?.filter(row => isDivisionSetupAction(row.status)).map(row => row.classId) || []);
        }
      })
      .catch(issue => { if (isCurrent()) setLoadError(issue?.message || 'The RankedIn classes could not be reviewed.'); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, event, expectedUserId, scopeId, retry]);

  const current = result || review;
  const ready = current?.state === 'ready';
  const complete = current?.state === 'complete';
  const blocked = current?.state === 'blocked';
  const blockedCount = review?.classes?.filter(row => row.status === 'blocked').length || 0;
  const actionable = ready && current.classes.some(row => isDivisionSetupAction(row.status));
  const canReviewAgain = !result && (loadError || blocked || ready && !actionable && blockedCount > 0);
  const classIds = actionable ? current.classes.filter(row => selected.includes(row.classId)).map(row => row.classId) : [];
  const canSave = Boolean(confirmed && classIds.length && !busy && !error);
  function select(classId, checked) {
    setSelected(previous => checked ? [...previous, classId] : previous.filter(id => id !== classId));
    setConfirmed(false);
  }
  function reviewAgain() {
    setLoadError('');
    setReview(null);
    setSelected([]);
    setConfirmed(false);
    setRetry(previous => previous + 1);
  }
  function save(submitEvent) {
    submitEvent.preventDefault();
    if (canSave) run(checks => confirmRankedinDivisionSetup({ client, event, expectedUserId, scopeId, review, classIds, ...checks }));
  }

  return <dialog ref={bindDialog} className="ap-payment-dialog cw-division-setup" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <div><p>{event.event_name}</p><h2 id={title}>Prepare 4M divisions</h2></div>
      <button type="button" className="ap-icon-button" disabled={busy} aria-label="Close division setup" onClick={close}>×</button>
    </header>
    <form onSubmit={save}>
      {!current && !loadError && <p role="status">Checking the classes for this RankedIn tournament…</p>}
      {current && <div className="cw-division-setup-source">
        <a href={buildRankedinTournamentUrl(current.providerId)} target="_blank" rel="noreferrer">
          <span>RankedIn event #{current.providerId}</span> <ExternalLink size={14} aria-hidden="true" />
        </a>
        {current.checkedAt && <time dateTime={current.checkedAt}>Checked {checkedTime.format(new Date(current.checkedAt))} SAST</time>}
      </div>}
      {ready && <>
        {actionable && <p>Review the selected classes and their proposed 4M divisions. You can prepare them before closing RankedIn registration.</p>}
        {!actionable && current.classes.every(row => row.status === 'mapped') && <p role="status">All RankedIn classes are linked to 4M divisions.</p>}
        <ul className="cw-division-setup-list" aria-label="RankedIn classes and proposed 4M divisions">
          {current.classes.map(row => <DivisionSetupRow key={row.classId} row={row} selected={selected.includes(row.classId)}
            disabled={busy || Boolean(error)} onSelect={select} />)}
        </ul>
        {actionable && <label className="cw-division-setup-attestation">
          <input type="checkbox" checked={confirmed} disabled={!classIds.length || busy || Boolean(error)}
            onChange={event => setConfirmed(event.target.checked)} />
          <span>I’ve reviewed the selected classes and divisions.</span>
        </label>}
      </>}
      {blocked && <p role="status" className="cw-division-setup-block">{sourceBlocks[current.reason] || '4M could not verify the classes for this tournament.'}</p>}
      {complete && <>
        <p role="status"><strong>{current.saved.length === 1 ? '1 division prepared' : `${current.saved.length} divisions prepared`}.</strong>
          {current.remaining > 0 && <> {current.remaining === 1 ? '1 more class is ready to prepare' : `${current.remaining} more classes are ready to prepare`}.</>}
          {blockedCount > 0 && <> {blockedCount === 1 ? '1 class still needs review' : `${blockedCount} classes still need review`}.</>}
        </p>
        <ul className="cw-division-setup-list" aria-label="Prepared 4M divisions">
          {current.saved.map(row => <li key={row.classId} className="cw-division-setup-row">
            <div className="cw-division-setup-row-title"><strong>{row.divisionName}</strong>
              <span className="ap-status ap-status--positive">{row.action === 'create' ? 'Created' : 'Linked'}</span></div>
          </li>)}
        </ul>
      </>}
      {(loadError || error) && <p role="alert">{loadError || error}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{complete ? 'Done' : 'Back to source'}</button>
        {canReviewAgain && <button type="button" className="ap-secondary" onClick={reviewAgain}>Review again</button>}
        {actionable && <button type="submit" className="ap-primary" disabled={!canSave}>
          {busy ? 'Preparing divisions…' : classIds.length ? `Prepare ${classIds.length} ${classIds.length === 1 ? 'division' : 'divisions'}` : 'Prepare selected divisions'}
        </button>}
      </footer>
    </form>
  </dialog>;
}

export default function CalendarRankedinDivisionSetup(props) {
  const { client, event, session, scopeId } = props;
  const userId = session?.user?.id;
  const accessToken = session?.access_token;
  const [identity, setIdentity] = useState({ client, event, userId, accessToken, scopeId, revision: 0 });
  if (identity.client !== client || identity.event !== event || identity.userId !== userId
      || identity.accessToken !== accessToken || identity.scopeId !== scopeId) {
    setIdentity({ client, event, userId, accessToken, scopeId, revision: identity.revision + 1 });
  }
  return <DivisionSetupDialog key={identity.revision} {...props} />;
}
