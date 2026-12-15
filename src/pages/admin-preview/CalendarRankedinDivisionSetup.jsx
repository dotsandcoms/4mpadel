import { useEffect, useId, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { buildRankedinTournamentUrl } from '../../utils/rankedinLink.admin.js';
import { confirmRankedinDivisionSetup, duplicateDivisionTargets, isDivisionSetupAction, reviewRankedinDivisionSetup } from './calendarRankedinDivisionSetup.js';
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

function DivisionSetupRow({ row, availableDivisions, destination, conflictHint, selected, disabled, onSelect, onDestination }) {
  const id = useId();
  const effectiveStatus = destination ? 'link' : row.status;
  const actionable = isDivisionSetupAction(effectiveStatus);
  const [status, tone] = rowStatus[effectiveStatus];
  const detail = destination ? `Link to ${destination.label} in 4M and keep its settings.` : {
    mapped: `Linked to ${row.divisionName} in 4M.`,
    create: 'Create a 4M division with this name. Registration starts closed.',
    link: `Link to ${row.divisionName} in 4M.`,
    blocked: row.reason,
  }[row.status];
  const choices = row.canLinkExisting ? availableDivisions.filter(division => division.divisionId !== row.divisionId) : [];
  const defaultChoice = {
    create: 'Create a new division',
    link: 'Use the suggested division',
    blocked: 'Choose an existing division',
  }[row.status];
  return <li className={`cw-division-setup-row${actionable ? ' cw-division-setup-row--choice' : ''}`}>
    {actionable && <input id={id} type="checkbox" checked={selected} disabled={disabled}
      aria-describedby={`${id}-detail`} onChange={event => onSelect(row.classId, event.target.checked)} />}
    <div className="cw-division-setup-row-body">
      <div className="cw-division-setup-row-title">
        {actionable ? <label id={`${id}-name`} htmlFor={id}>{row.name}</label> : <strong id={`${id}-name`}>{row.name}</strong>}
        <span className={`ap-status ap-status--${tone}`}>{status}</span>
      </div>
      <p id={`${id}-detail`}>{detail}</p>
      {choices.length > 0 && <div className="cw-division-setup-destination">
        <label id={`${id}-target-label`} htmlFor={`${id}-target`}>4M division</label>
        <select id={`${id}-target`} aria-labelledby={`${id}-target-label ${id}-name`}
          aria-describedby={conflictHint ? `${id}-detail ${conflictHint}` : `${id}-detail`}
          aria-invalid={conflictHint ? true : undefined} value={destination?.divisionId || ''} disabled={disabled}
          onChange={event => onDestination(row, event.target.value)}>
          <option value="">{defaultChoice}</option>
          {choices.map(division => <option key={division.divisionId} value={division.divisionId}>{division.label}</option>)}
        </select>
      </div>}
    </div>
  </li>;
}

function labelledDivisions(divisions) {
  const nameKey = name => name.trim().toLowerCase();
  const counts = new Map();
  for (const { divisionName } of divisions) {
    const key = nameKey(divisionName);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return divisions.map(division => ({ ...division, label: counts.get(nameKey(division.divisionName)) > 1
    ? `${division.divisionName} · ${division.divisionId}` : division.divisionName }));
}

function DivisionSetupDialog({ client, event, session, scopeId, onCompareRoster, onClose }) {
  const title = useId();
  const expectedUserId = session?.user?.id;
  const [review, setReview] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState([]);
  const [destinations, setDestinations] = useState({});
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
  const availableDivisions = labelledDivisions(review?.availableDivisions || []);
  const divisionById = new Map(availableDivisions.map(division => [division.divisionId, division]));
  const unresolved = review?.classes?.filter(row => row.status !== 'mapped') || [];
  const blockedCount = complete ? unresolved.length - current.saved.length - current.remaining
    : unresolved.filter(row => row.status === 'blocked').length;
  const actionable = ready && current.classes.some(row => isDivisionSetupAction(row.status)
    || (row.canLinkExisting && availableDivisions.some(division => division.divisionId !== row.divisionId)));
  const canReviewAgain = !result && (loadError || blocked || ready && !actionable && blockedCount > 0);
  const selectedRows = actionable ? current.classes.filter(row => selected.includes(row.classId)
    && (isDivisionSetupAction(row.status) || destinations[row.classId])) : [];
  const classIds = selectedRows.map(row => row.classId);
  const divisionSelections = selectedRows.flatMap(row => destinations[row.classId]
    ? [{ classId: row.classId, divisionId: destinations[row.classId] }] : []);
  const duplicates = duplicateDivisionTargets(selectedRows.map(row => destinations[row.classId] || row.divisionId));
  const canSave = Boolean(confirmed && classIds.length && !duplicates.size && !busy && !error);
  function select(classId, checked) {
    setSelected(previous => checked ? [...new Set([...previous, classId])] : previous.filter(id => id !== classId));
    setConfirmed(false);
  }
  function setDestination(row, divisionId) {
    if (divisionId && !divisionById.has(divisionId)) return;
    setDestinations(previous => ({ ...previous, [row.classId]: divisionId }));
    if (divisionId || !isDivisionSetupAction(row.status)) select(row.classId, Boolean(divisionId));
    else setConfirmed(false);
  }
  function reviewAgain() {
    setLoadError('');
    setReview(null);
    setSelected([]);
    setDestinations({});
    setConfirmed(false);
    setRetry(previous => previous + 1);
  }
  function save(submitEvent) {
    submitEvent.preventDefault();
    if (canSave) run(checks => confirmRankedinDivisionSetup({ client, event, expectedUserId, scopeId, review, classIds, divisionSelections, ...checks }));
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
        {actionable && <p>Review the selected classes before preparing them.
          {availableDivisions.length > 0 && <> Choose an existing 4M division when it already represents the class.</>}
          {' '}You can do this while RankedIn signup is open.</p>}
        {current.availableDivisionsTruncated && <p>Showing the first {availableDivisions.length} available 4M divisions.</p>}
        {!actionable && current.classes.every(row => row.status === 'mapped') && <p role="status">All RankedIn classes are linked to 4M divisions.</p>}
        <ul className="cw-division-setup-list" aria-label="RankedIn classes and proposed 4M divisions">
          {current.classes.map(row => <DivisionSetupRow key={row.classId} row={row} availableDivisions={availableDivisions}
            destination={divisionById.get(destinations[row.classId])} selected={selected.includes(row.classId)}
            conflictHint={selected.includes(row.classId) && duplicates.has((destinations[row.classId] || row.divisionId)?.toLowerCase()) ? `${title}-conflict` : null}
            disabled={busy || Boolean(error)} onSelect={select} onDestination={setDestination} />)}
        </ul>
        {duplicates.size > 0 && <p id={`${title}-conflict`} className="cw-division-setup-block" role="status">Choose a different 4M division for each selected RankedIn class.</p>}
        {actionable && <label className="cw-division-setup-attestation">
          <input type="checkbox" checked={confirmed} disabled={!classIds.length || duplicates.size > 0 || busy || Boolean(error)}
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
        {complete && onCompareRoster && <button type="button" className="ap-primary" onClick={onCompareRoster}>Compare RankedIn roster</button>}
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
