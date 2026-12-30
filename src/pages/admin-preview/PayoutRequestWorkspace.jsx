import { useTableSort } from './useTableSort.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import SearchableDropdown from '../../components/SearchableDropdown';
import { fetchAllRows } from '../../utils/fetchAllRows';
import { formatBankingDestination } from './reviewOrganisationBanking.js';
import { isActivePayoutRequest, MAX_PAYOUT_PAID_AMOUNT } from '../../utils/organisationBanking';
import { southAfricanToday } from '../../utils/licenseReporting';
import { FreshPreviewVerification } from './PreviewAuthenticator';
import { financeDate } from './financeOverviewData';
import { canRemoveRecordedPayout, checkPayoutRequest, loadPayoutSettlement, loadPayoutWorkspace, payoutScope, PayoutSubmissionUnconfirmed, submitPayoutAction, verifyPayoutIdentity, verifyPayoutRetry } from './payoutOperations';
import RecordLoading from './RecordLoading';
import { Banknote, History, Landmark, LockKeyhole, RefreshCw } from 'lucide-react';
import { payoutHold } from './settlementReview.js';
import HistoricalPaymentDialog from './HistoricalPaymentDialog.jsx';
import PayoutStageQueue from './PayoutStageQueue.jsx';
import EventIncomeStatement from './EventIncomeStatement.jsx';
import './PayoutRequestWorkspace.css';

const rand = value => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(value);
const bankFields = [
  ['bank_name', 'Bank name', 2, 80], ['account_holder', 'Account holder', 2, 120],
  ['account_number', 'Account number', 6, 20, '[0-9]{6,20}'],
  ['confirmation', 'Confirm account number', 6, 20, '[0-9]{6,20}'],
  ['branch_code', 'Branch code', 6, 6, '[0-9]{6}'],
];

function BankingEditor({ summary, onReview, onCancel }) {
  const [type, setType] = useState('');
  const [error, setError] = useState('');
  function review(event) {
    event.preventDefault();
    const input = Object.fromEntries(new FormData(event.currentTarget));
    if (input.account_number !== input.confirmation) {
      setError('The account numbers do not match.');
      event.currentTarget.elements.confirmation.focus();
      return;
    }
    delete input.confirmation;
    delete input.acknowledged;
    onReview({ kind: 'save', purpose: 'save banking details', input: { ...input, account_type: type, expected_version: summary.version || null } });
    event.currentTarget.reset();
  }
  return <form className="lw-editor" onSubmit={review} autoComplete="off">
    <h3>{summary.saved ? 'Replace banking details' : 'Add banking details'}</h3>
    <div className="lw-fields">{bankFields.map(([field, label, minLength, maxLength, pattern]) => (
      <label key={field} className="lw-field"><span>{label}</span><input name={field} required minLength={minLength} maxLength={maxLength}
        pattern={pattern} inputMode={pattern ? 'numeric' : undefined} type={field === 'account_number' || field === 'confirmation' ? 'password' : 'text'}
        autoComplete="off" spellCheck={false} /></label>
    ))}
      <label className="lw-field"><span>Account type</span><SearchableDropdown value={type} onChange={event => setType(event.target.value)} required>
        <option value="">Select account type</option><option value="current">Current / cheque</option><option value="savings">Savings</option><option value="transmission">Transmission</option>
      </SearchableDropdown></label>
    </div>
    <label className="lw-check"><input type="checkbox" name="acknowledged" required />I confirm these are the organisation’s authorised payout details.</label>
    {error && <p role="alert">{error}</p>}
    <div className="lw-actions"><button className="ap-primary" disabled={!type}>Review banking details</button><button type="button" className="ap-secondary" onClick={onCancel}>Cancel</button></div>
  </form>;
}

function EventPayoutForm({ client, session, platform, onHistoricalChange, organisationId, data, onReview, selectedEventId, onEventChange, amount, onAmountChange, uncertain, locked }) {
  const eventId = data.events.some(event => String(event.id) === String(selectedEventId)) ? String(selectedEventId) : '';
  const [historicalOpen, setHistoricalOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [manual, setManual] = useState({ amount:'', note:'', paidAt:southAfricanToday() });
  const [snapshot, setSnapshot] = useState(null);
  const [retry, setRetry] = useState(0);
  const key = `${eventId}:${retry}`;
  const reply = snapshot?.key === key ? snapshot : null;
  useEffect(() => {
    if (!eventId) return;
    const request = new AbortController();
    loadPayoutSettlement(client, organisationId, eventId, request.signal)
      .then(result => { if (!request.signal.aborted) setSnapshot({ key, result }); })
      .catch(error => { if (!request.signal.aborted) setSnapshot({ key, error: error.message }); });
    return () => request.abort();
  }, [client, eventId, organisationId, key]);
  const settlement = reply?.result?.settlement;
  const rules = reply?.result?.rules;
  const requested = Number(amount);
  const activeRequest = data.requests.find(request => String(request.event_id) === eventId && isActivePayoutRequest(request.status));
  const pending = Boolean(activeRequest);
  const canRecordHistorical = platform && data.canProcess && reply?.result?.historical && !pending && !uncertain;
  const canEnterAmount = data.banking.saved && !pending && rules?.canRequest
    && Number.isFinite(rules.maxRequestable) && rules.maxRequestable > 0;
  const canSubmit = !uncertain && !locked && confirmed && canEnterAmount && requested > 0 && requested <= rules.maxRequestable;
  function review(event) {
    event.preventDefault();
    if (!canSubmit) return;
    onReview({
      kind: 'request', destination: formatBankingDestination(data.banking),
      lastFour: data.banking.last_four,
      input: { event_id: Number(eventId), amount: requested, request_id: crypto.randomUUID(), expected_version: data.banking.version },
    });
  }
  return <section className="lw-editor po-settlement"><h2><Banknote size={19} />Request event payout</h2>
    <label className="lw-field"><span>Event</span><SearchableDropdown value={eventId} disabled={locked} onChange={event => { onEventChange(event.target.value); setConfirmed(false); }}>
      <option value="">Select a manual event</option>{data.events.map(event => <option key={event.id} value={String(event.id)}>{event.event_name}</option>)}
    </SearchableDropdown></label>
    {eventId && !reply && <p role="status">Verifying current event receipts…</p>}
    {reply?.error && <div role="alert"><p>{reply.error}</p><button type="button" className="ap-secondary" onClick={() => setRetry(n => n + 1)}>Retry settlement</button></div>}
    {settlement && <form onSubmit={review}>
      <dl className="po-totals">
        {[['Current entry payments', 'grossEntryFees'], ['Platform fees', 'commission'], ['Paid out', 'interimPaid'], ['Balance due', 'dueToOrg']].map(([title, field]) =>
          <div key={field} data-field={field} data-overpaid={field === 'dueToOrg' && settlement[field] < 0}><dt>{title}</dt><dd>{rand(settlement[field])}</dd></div>)}
      </dl>
      <div className="po-guidance" data-blocked={pending || !data.banking.saved || Boolean(rules.blockedReason)}>
        <p>{canRecordHistorical && reply.result.hold && 'New payout requests are on hold. '}{reply.result.hold || (pending
          ? activeRequest.status === 'approved' ? 'An approved request is awaiting payment for this event.' : 'A payout request is awaiting approval for this event.'
          : rules.blockedReason || rules.helperText)}</p>
        {!data.banking.saved && !pending && <p>Add banking details before requesting a payout.</p>}
      </div>
      {canEnterAmount && <>
        <label className="lw-field"><span>Payout amount (R), up to {rand(rules.maxRequestable)}</span><input type="number" required min="0.01" max={rules.maxRequestable} step="0.01" value={amount} disabled={locked} onChange={event => onAmountChange(event.target.value)} /></label>
        <div className="lw-actions"><button type="button" className="ap-secondary" disabled={locked} onClick={() => onAmountChange(String(rules.maxRequestable))}>Use max</button></div>
        <label className="lw-check"><input type="checkbox" checked={confirmed} disabled={locked} onChange={event => setConfirmed(event.target.checked)} />Use {formatBankingDestination(data.banking)}</label>
        <button type="submit" className="ap-primary" disabled={!canSubmit}>Review payout request</button>
      </>}
    </form>}
    {canRecordHistorical && <>
      <div className="po-section-header">
        <p>Already paid the organiser? Record a past transfer without completing the event or changing rankings.</p>
        <button type="button" className="ap-secondary" disabled={locked} onClick={() => setHistoricalOpen(true)}>Record historical payment</button>
      </div>
      {historicalOpen && <HistoricalPaymentDialog key={eventId} client={client} session={session}
        event={reply.result.event} balance={settlement.dueToOrg}
        onClose={({ refresh }) => {
          setHistoricalOpen(false);
          if (refresh) onHistoricalChange();
        }} />}
    </>}
    {data.canProcess && reply?.result?.event && <details>
      <summary>Recorded interim payments ({reply.result.event.organiser_interim_payments?.length ?? 0})</summary>
      {(reply.result.event.organiser_interim_payments || []).map(row => <div className="lw-actions" key={row.id}>
        <p>{row.paid_at} · {rand(row.amount)} {row.note && `· ${row.note}`}</p>
        {canRemoveRecordedPayout(row) && <button type="button" className="ap-secondary" onClick={()=>onReview({
          kind:'remove_interim', purpose:'remove this interim payment record', input:{eventId:Number(eventId), recordId:row.id, amount:Number(row.amount)},
        })}>Remove recorded payment</button>}
      </div>)}
      {!reply.result.hold && !pending && <form onSubmit={event=>{
        event.preventDefault();
        onReview({kind:'record_interim', purpose:'record this interim payment', input:{...manual, amount:Number(manual.amount), eventId:Number(eventId)}});
      }}>
        <div className="lw-fields">
          <label className="lw-field"><span>Interim amount (R)</span><input required type="number" min="0.01" step="0.01" value={manual.amount} onChange={e=>setManual(value=>({...value,amount:e.target.value}))}/></label>
          <label className="lw-field"><span>Date paid</span><input type="date" required value={manual.paidAt} onChange={e=>setManual(value=>({...value,paidAt:e.target.value}))}/></label>
          <label className="lw-field"><span>Payout note</span><input value={manual.note} onChange={e=>setManual(value=>({...value,note:e.target.value}))}/></label>
        </div>
        <button type="submit" className="ap-secondary">Review recorded payment</button>
      </form>}
    </details>}
  </section>;
}

function ConfidentialBankingDetails({ title, details, description, focusPanel, onHide }) {
  return <div className="lw-review" data-private="true" tabIndex={focusPanel ? -1 : undefined} ref={focusPanel}
    role="group" aria-label={title}>
    <header className="lw-actions"><h3>{title}</h3><button type="button" className="ap-secondary" onClick={onHide}>Hide account details</button></header>
    {description && <p>{description}</p>}
    <dl>{[['Bank','bank_name'],['Account holder','account_holder'],['Account number','account_number'],['Branch code','branch_code'],['Account type','account_type']].map(([label, key]) => (
      <div key={key}><dt>{label}</dt><dd>{details[key]}</dd></div>
    ))}</dl>
    <p>These details hide after 60 seconds.</p>
  </div>;
}

const payoutState = {
  pending: { label: 'Awaiting approval', tone: 'warning' },
  approved: { label: 'Awaiting payment', tone: 'warning' },
  paid: { label: 'Settled', tone: 'positive' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};
const viewStatus = { requests: 'pending', pending: 'approved', settled: 'paid' };
const displayedAmount = request => request.status === 'paid' ? request.paid_amount ?? request.amount : request.amount;

function PayoutPaymentForm({ request, onReview, onCancel, focusPanel }) {
  function reviewPayment(event) {
    event.preventDefault();
    const paid = event.currentTarget.elements.amount.valueAsNumber;
    if (!Number.isFinite(paid) || paid <= 0 || paid > MAX_PAYOUT_PAID_AMOUNT || Math.round(paid * 100) / 100 !== paid) return;
    onReview({ kind: 'settle', purpose: 'record this payout', request, input: { request_id: request.id, amount: paid } });
  }
  return <form className="lw-review" aria-label="Record payout" ref={focusPanel} tabIndex={-1} onSubmit={reviewPayment}>
    <h3>Record payout</h3>
    <p>{request.event_name} · Approved amount {rand(request.amount)}. Enter the amount you transferred to the organiser.</p>
    <p>Check Payments to organiser for an existing record of the same transfer before saving.</p>
    <div className="lw-fields"><label className="lw-field"><span>Amount paid (R)</span>
      <input name="amount" type="number" inputMode="decimal" min="0.01" max={MAX_PAYOUT_PAID_AMOUNT} step="0.01" required />
    </label></div>
    <div className="lw-actions">
      <button type="submit" className="ap-primary">Review payment</button>
      <button type="button" className="ap-secondary" onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}

function OrganisationPayouts({ client, session, organisationId, platform, revision, selectedEventId, onEventChange, amount, onAmountChange,
  uncertain: unconfirmedAttempt, onAttemptChange, reviewTarget, onPayoutChange, view }) {
  const table = useTableSort([
    ['Event / requested', row => [row.event_name, Date.parse(row.created_at)]], ['Amount', row => Number(displayedAmount(row))],
    ['Destination', 'last_four'], ['Status', 'status'],
  ]);
  const [reply, setReply] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState(false);
  const [action, setAction] = useState(null);
  const [paymentRequestId, setPaymentRequestId] = useState(null);
  const [financeRequestId, setFinanceRequestId] = useState(null);
  const [revealed, setRevealed] = useState(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lifetime = useRef(null);
  const revealEpoch = useRef(0);
  const restoreSavedRevealFocus = useRef(false);
  const focusSavedRevealTrigger = useCallback(button => {
    if (button && restoreSavedRevealFocus.current) {
      restoreSavedRevealFocus.current = false;
      button.focus();
    }
  }, []);
  const focusSavedPanel = useCallback(panel => panel?.focus(), []);
  const restoreRefreshFocus = useRef(false);
  const focusRefreshButton = useCallback(button => {
    if (!button || !restoreRefreshFocus.current) return;
    restoreRefreshFocus.current = false;
    button.focus({ preventScroll: true });
  }, []);
  const running = useRef(false);
  const requestKey = `${revision}:${refresh}`;
  const answer = reply?.requestKey === requestKey ? reply : null;
  const data = answer?.data;
  const visibleStatus = viewStatus[view];
  const rows = data?.requests.filter(request => (!reviewTarget || request.id === reviewTarget.id)
    && (!visibleStatus || request.status === visibleStatus
      || (view === 'requests' && !reviewTarget && request.status === 'cancelled')));
  const paymentRequest = rows?.find(request => request.id === paymentRequestId && request.status === 'approved');
  const showRequestTools = (!view || view === 'requests') && !reviewTarget;
  const showRowActions = data?.canProcess && view !== 'settled';
  const isRequestAction = Boolean(action?.input.request_id && action.kind !== 'request');
  const isSelected = request => reviewTarget?.id === request.id && (!reviewTarget.status || request.status === reviewTarget.status);
  const financeRequest = rows?.find(request => request.id === financeRequestId) || rows?.find(isSelected);
  const focusFinance = useRef(false);
  const focusFinancePanel = useCallback(panel => {
    if (!panel || !focusFinance.current) return;
    focusFinance.current = false;
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'start' });
  }, []);
  const historyPanel = useRef(null);
  const lastReview = useRef(null);
  useEffect(() => {
    if (!data || !reviewTarget || lastReview.current === reviewTarget) return;
    lastReview.current = reviewTarget;
    const target = historyPanel.current.querySelector('[data-highlighted="true"]') || historyPanel.current;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  }, [data, reviewTarget]);
  const canRevealSaved = platform && data?.canProcess && data.banking.can_process === true && data.banking.saved && data.banking.version;
  const revealedSaved = canRevealSaved && revealed?.accountVersion === data.banking.version ? revealed.details : null;
  const revealedRequest = rows?.find(request => request.id === revealed?.requestId && isActivePayoutRequest(request.status));
  const uncertain = data?.events.some(event => String(event.id) === String(selectedEventId)) ? unconfirmedAttempt : null;
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    const hideBank = () => {
      if (!document.hidden) return;
      revealEpoch.current++;
      setRevealed(null);
      setAction(current => ['reveal_saved_account', 'reveal'].includes(current?.kind) ? null : current);
    };
    document.addEventListener('visibilitychange', hideBank);
    const authSubscription = client.auth.onAuthStateChange?.(event => {
      if (event !== 'SIGNED_OUT') return;
      controller.abort();
      revealEpoch.current++;
      setRevealed(null);
      setAction(null);
      setPaymentRequestId(null);
      setFinanceRequestId(null);
      setEditing(false);
    })?.data?.subscription;
    return () => {
      controller.abort();
      authSubscription?.unsubscribe();
      document.removeEventListener('visibilitychange', hideBank);
    };
  }, [client]);
  useEffect(() => {
    revealEpoch.current++;
    setRevealed(null);
    setPaymentRequestId(null);
  }, [requestKey]);
  useEffect(() => {
    const controller = new AbortController();
    loadPayoutWorkspace(client, session, organisationId, controller.signal)
      .then(result => { if (!controller.signal.aborted) setReply({ requestKey, data: result }); })
      .catch(error => { if (!controller.signal.aborted) setReply({ requestKey, error: error.message }); });
    return () => controller.abort();
  }, [client, session, organisationId, requestKey]);
  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(() => setRevealed(null), 60000);
    return () => clearTimeout(timer);
  }, [revealed]);
  function review(next) {
    if (running.current) return;
    if (next.request) setFinanceRequestId(next.request.id);
    setAction(next); setEditing(false); setNotice(''); setError(''); setRevealed(null);
    setPaymentRequestId(null);
  }
  function recordPayment(request) {
    setPaymentRequestId(request.id);
    setFinanceRequestId(request.id);
    setEditing(false);
    setNotice('');
    setError('');
    setRevealed(null);
  }
  function hideSavedAccount() {
    restoreSavedRevealFocus.current = true;
    setRevealed(null);
    setAction(null);
  }
  const sameAttempt = uncertain && Number(amount) === uncertain.input.amount;
  async function recheck(retry) {
    if (!uncertain || (retry && !sameAttempt) || running.current || lifetime.current?.aborted) return;
    running.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    setRevealed(null);
    const signal = lifetime.current;
    try {
      const result = await (retry ? verifyPayoutRetry : checkPayoutRequest)(client, session, organisationId, uncertain, signal);
      if (signal.aborted) return;
      if (result.saved) {
        onAttemptChange(uncertain.input.event_id, null);
        if (sameAttempt) onAmountChange('');
        setNotice('The original payout request was found in payout history.');
        onPayoutChange?.();
        setRefresh(n => n + 1);
      } else if (retry) {
        setAction({ ...uncertain, retry:true });
      } else {
        setNotice('The original request has not appeared in payout history.');
      }
    } catch (failure) {
      if (!signal.aborted) setError(failure.message || 'The payout request status could not be checked.');
    } finally {
      running.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  async function confirm() {
    if (!action || running.current || lifetime.current?.aborted) return;
    const revealSaved = action.kind === 'reveal_saved_account';
    if ((action.kind === 'reveal' || revealSaved) && document.hidden) return;
    running.current = true;
    setBusy(true);
    const signal = lifetime.current;
    const epoch = revealEpoch.current;
    try {
      const result = await submitPayoutAction(client, session, organisationId, action, signal);
      if (signal.aborted) return;
      if (action.kind === 'reveal' || revealSaved) {
        if (epoch === revealEpoch.current && !document.hidden) {
          setRevealed(revealSaved ? { accountVersion: action.input.expected_version, details: result }
            : { requestId: action.input.request_id, details: result });
        }
      } else {
        if (action.kind === 'request') {
          onAttemptChange(action.input.event_id, null);
          onAmountChange('');
        }
        if (['resolve', 'request', 'approve', 'settle'].includes(action.kind)) onPayoutChange?.(action.kind);
        setNotice(action.kind === 'request'
          ? (result.recovered ? 'The original payout request was found in payout history.'
            : result.notified ? 'Payout request saved and sent to 4M admin.' : 'Payout request saved. 4M can view it in payout requests.')
          : action.kind === 'approve' ? 'Payout approved and awaiting payment.'
          : action.kind === 'settle' ? 'Payout settled.'
          : action.kind === 'resolve' ? 'Payout request cancelled.' : action.kind === 'record_interim' ? 'Interim payment recorded.'
          : action.kind === 'remove_interim' ? 'Interim payment removed.' : 'Banking details updated.');
        setRefresh(n => n + 1);
      }
      setAction(null);
    } catch (failure) {
      if (!signal.aborted) {
        if (failure instanceof PayoutSubmissionUnconfirmed) onAttemptChange(action.input.event_id, action);
        if (['approve', 'settle'].includes(action.kind)) {
          setRefresh(n => n + 1);
          onPayoutChange?.();
        }
        setError(failure.message || 'The secure action could not be completed.');
        setAction(null);
      }
    } finally {
      running.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  if (!answer) return <RecordLoading label="Loading secure payout details…" />;
  if (!data) return <section role="alert"><p>{answer.error}</p><button className="ap-secondary" onClick={() => setRefresh(n => n + 1)}>Retry secure payouts</button></section>;
  const recordedEdit = ['record_interim', 'remove_interim'].includes(action?.kind);
  const locked = Boolean(action) || Boolean(paymentRequest) || busy;
  const payoutRequest = action?.kind === 'request';
  const reviewPanel = action && <div className="lw-review" ref={focusSavedPanel} tabIndex={-1}>
    <h3>{payoutRequest ? 'Confirm payout request' : recordedEdit ? 'Review recorded payout' : `Verify to ${action.purpose}`}</h3>
    {action.kind === 'approve' && <p>Approve {rand(action.request.amount)} for {action.request.event_name}. The request will move to Pending payouts.</p>}
    {action.kind === 'settle' && <p>Record the completed transfer of {rand(action.input.amount)} for {action.request.event_name} and settle the request.</p>}
    {payoutRequest && <p>Request {rand(action.input.amount)} to {action.destination} for manual processing.</p>}
    {recordedEdit && <p>{action.kind === 'record_interim' ? 'Record this completed bank payment' : 'Remove this recorded payment'} · {rand(action.input.amount)}</p>}
    {payoutRequest || recordedEdit ? <div className="lw-actions">
      <button type="button" className="ap-primary" disabled={busy} onClick={confirm}>
        {busy ? 'Saving…' : payoutRequest ? 'Send payout request' : 'Confirm recorded payout change'}
      </button>
      <button type="button" className="ap-secondary" disabled={busy} onClick={() => setAction(null)}>Cancel</button>
    </div> : <FreshPreviewVerification key={action.purpose} client={client} actorId={session.user.id} purpose={action.purpose}
      onVerified={confirm} onCancel={() => {
        if (running.current) return;
        if (action.kind === 'reveal_saved_account') hideSavedAccount();
        else setAction(null);
      }} allowEnrollment />}
  </div>;

  return <div className="po-details">
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}
    {showRequestTools && <section className="lw-editor po-banking" data-private="true">
      <header className="po-section-header"><div><h2><Landmark size={19} />Payout banking details</h2><p>{formatBankingDestination(data.banking)}</p></div>
        {!editing && !locked && <div className="lw-actions">
          {canRevealSaved && !revealedSaved && <button ref={focusSavedRevealTrigger} type="button" className="ap-secondary" onClick={() => review({
            kind: 'reveal_saved_account', purpose: 'view saved banking details', lastFour: data.banking.last_four,
            input: { expected_version: data.banking.version },
          })}>View saved banking details</button>}
          <button type="button" className="ap-secondary" onClick={() => { setRevealed(null); setEditing(true); }}>{data.banking.saved ? 'Replace banking details' : 'Add banking details'}</button>
          {data.banking.saved && <button className="ap-secondary" onClick={() => review({ kind: 'remove', purpose: 'remove the saved payout account', input: { expected_version: data.banking.version } })}>Remove saved account</button>}
        </div>}
      </header>
      {editing && <BankingEditor summary={data.banking} onReview={review} onCancel={() => setEditing(false)} />}
      {!editing && !action && <p className="po-private"><LockKeyhole size={14} />Existing requests keep the bank account confirmed at submission.</p>}
      {revealedSaved && <ConfidentialBankingDetails title="Confidential saved banking details" details={revealedSaved}
        focusPanel={focusSavedPanel} onHide={hideSavedAccount} />}
      {!isRequestAction && reviewPanel}
    </section>}
    {showRequestTools && uncertain && !action && !editing && <section className="lw-editor" aria-label="Previous payout request">
      <h2>Previous payout request</h2>
      <p>Reviewed amount {rand(uncertain.input.amount)} to {uncertain.destination}.</p>
      {!sameAttempt && <p>Enter the original amount to retry this request.</p>}
      <div className="lw-actions">
        <button type="button" className="ap-secondary" disabled={busy} onClick={() => recheck(false)}>Check request status</button>
        <button type="button" className="ap-secondary" disabled={busy || !sameAttempt} onClick={() => recheck(true)}>Retry same payout request</button>
      </div>
    </section>}
    {showRequestTools && !editing && !action && !paymentRequest && <EventPayoutForm client={client} session={session} platform={platform}
      organisationId={organisationId} data={data} onReview={review} onHistoricalChange={() => {
        onAmountChange('');
        setRefresh(n => n + 1);
        onPayoutChange?.('historical');
      }}
      selectedEventId={selectedEventId} amount={amount} onAmountChange={onAmountChange} onEventChange={onEventChange}
      uncertain={uncertain} locked={busy} />}
    <section className="lw-editor po-history" ref={historyPanel} tabIndex={-1} aria-label="Payout request history">
      <header className="po-section-header"><div><h2><History size={19} />{view === 'pending' ? 'Approved requests' : view === 'settled' ? 'Payment details' : 'Request history'}</h2>
        {view !== 'settled' && <p>4M processes bank transfers manually.</p>}</div>
      <button className="ap-secondary" ref={focusRefreshButton} disabled={locked} onClick={() => {
        restoreRefreshFocus.current = true;
        setRevealed(null);
        setRefresh(n => n + 1);
        onPayoutChange?.();
      }}><RefreshCw size={15} />Refresh requests</button></header>
      {reviewTarget && !rows.some(isSelected) && <p role="status">This request has changed status. Check the payout tabs for its current stage.</p>}
      {isRequestAction && reviewPanel}
      {paymentRequest && <PayoutPaymentForm request={paymentRequest} onReview={review} onCancel={() => setPaymentRequestId(null)} focusPanel={focusSavedPanel} />}
      {revealedRequest && <ConfidentialBankingDetails title="Confidential payout destination" details={revealed.details}
        description={`${revealedRequest.event_name} · ${rand(revealedRequest.amount)} · Account ending ${revealedRequest.last_four}`}
        onHide={() => setRevealed(null)} />}
      {rows.length > 0 && <div className="po-scroll"><table aria-label="Organiser payout requests">
        <thead><tr>{table.headers}{showRowActions && <th scope="col">Actions</th>}</tr></thead>
        <tbody>{table.order(rows).map(request => {
          const active = isActivePayoutRequest(request.status);
          const hold = active && payoutHold(data.checks.get(Number(request.event_id)));
          const status = payoutState[request.status];
          return <tr key={request.id} tabIndex={-1} data-highlighted={isSelected(request)}>
            <td><strong>{request.event_name}</strong><small>Requested {financeDate(request.created_at)}</small>
              {financeRequest?.id !== request.id && <button className="ap-text-button po-recon-link" type="button" disabled={locked}
                onClick={() => { focusFinance.current = true; setFinanceRequestId(request.id); }}
                aria-label={`Review reconciliation for ${request.event_name}`}>Review reconciliation</button>}
            </td>
            <td><strong>{rand(displayedAmount(request))}</strong>{request.status === 'paid' && <small>Requested {rand(request.amount)}</small>}</td>
            <td>Ending {request.last_four}{request.account_changed && active && <small>The saved account changed or was removed. Confirm the original account with the organisation before paying, or cancel the request and ask for a new one.</small>}</td>
            <td><span className={`ap-status ap-status--${status?.tone || 'neutral'}`}>{status?.label || request.status}</span>
              {request.status === 'approved' && request.approved_at && <small>Approved {financeDate(request.approved_at)}</small>}
              {request.status === 'paid' && request.resolved_at && <small>Paid {financeDate(request.resolved_at)}</small>}</td>
            {showRowActions && <td>{active && <>
              <div className="fo-report-actions">
                {request.status === 'pending'
                  ? <button type="button" className="ap-primary" disabled={locked || Boolean(hold)} onClick={() => review({
                    kind: 'approve', purpose: 'approve this payout', request, input: { request_id: request.id },
                  })}>Approve payout</button>
                  : <button type="button" className="ap-primary" disabled={locked || Boolean(hold)} onClick={() => recordPayment(request)}>Record payout</button>}
                <button type="button" className="ap-secondary" disabled={locked} onClick={() => review({ kind: 'reveal', purpose: 'view banking details', input: { request_id: request.id } })}>Reveal</button>
                <button type="button" className="ap-secondary" disabled={locked} onClick={() => review({ kind: 'resolve', purpose: 'cancel this payout request', input: { request_id: request.id, status: 'cancelled' } })}>Cancel request</button>
              </div>
              {hold && <small>{hold}</small>}
            </>}</td>}
          </tr>;
        })}</tbody></table></div>}
      {!rows.length && <p>No payout requests {visibleStatus ? 'in this stage.' : 'yet.'}</p>}
    </section>
    {financeRequest && <div className="po-reconciliation" key={financeRequest.id} ref={focusFinancePanel} tabIndex={-1}
      role="region" aria-label={`Event reconciliation for ${financeRequest.event_name}`}>
      <EventIncomeStatement key={requestKey} client={client} session={session} scopeId={`org:${organisationId}`}
        eventId={financeRequest.event_id} payoutReview />
    </div>}
  </div>;
}

export default function PayoutRequestWorkspace({ client, session, permissions, scopeId, refreshRevision = 0, initialEventId, initialOrganisationId,
  view, queue, onPayoutChange }) {
  const [reviewTarget, setReviewTarget] = useState(null);
  const [stageNotice, setStageNotice] = useState('');
  const scope = payoutScope(session, permissions, scopeId);
  const [reply, setReply] = useState(null);
  const [organisation, setOrganisation] = useState(() => String(initialOrganisationId || ''));
  const [eventDraft, setEventDraft] = useState(null);
  const [attempts, setAttempts] = useState(() => new Map());
  const [retry, setRetry] = useState(0);
  const platformPicker = scope?.platform && !scope.organisationId;
  const showPicker = platformPicker && view === 'requests';
  const userId = session?.user?.id;
  const requestKey = `${userId}:${retry}:${refreshRevision}`;
  const replyForScope = reply?.key === requestKey ? reply : null;
  useEffect(() => {
    if (!showPicker) return;
    const controller = new AbortController();
    verifyPayoutIdentity(client, { user: { id: userId } }, controller.signal)
      .then(() => fetchAllRows(() => client.from('organisations').select('id,name').eq('status','approved').order('name').order('id')))
      .then(rows => { if (!controller.signal.aborted) setReply({ key: requestKey, rows }); })
      .catch(error => { if (!controller.signal.aborted) setReply({ key: requestKey, error: error.message }); });
    return () => controller.abort();
  }, [client, showPicker, requestKey, userId]);
  if (!scope) return <section className="ap-section"><h1>Payouts</h1><p>Select an organisation you own or administer.</p></section>;
  const selected = scope.organisationId || reviewTarget?.organisationId
    || (showPicker ? replyForScope?.rows?.find(row => row.id === organisation)?.id : null);
  const linkedEvent = reviewTarget?.eventId ?? (!initialOrganisationId || selected === initialOrganisationId ? initialEventId : null);
  function reviewRequest(row) {
    setStageNotice('');
    setOrganisation(row.organisation_id);
    setEventDraft(null);
    setReviewTarget({ id: row.id, eventId: row.event_id, organisationId: row.organisation_id, status: row.status });
  }
  function payoutChanged(action) {
    if (platformPicker && action === 'approve') {
      setStageNotice('Payout approved. It is now in Pending payouts.');
      setReviewTarget(null);
    } else if (platformPicker && action === 'settle') {
      setStageNotice('Payment recorded. The payout is now in Settled payouts.');
      setReviewTarget(null);
    }
    onPayoutChange?.();
  }
  const draftKey = JSON.stringify([userId, selected, linkedEvent]);
  const draft = eventDraft?.key === draftKey ? eventDraft : null;
  const eventId = draft ? draft.eventId : linkedEvent;
  const attemptKey = id => JSON.stringify([userId, selected, Number(id)]);
  function updateAttempt(id, attempt) {
    setAttempts(previous => {
      const next = new Map(previous);
      if (attempt) next.set(attemptKey(id), attempt);
      else next.delete(attemptKey(id));
      return next;
    });
  }
  return <section className="fo-root po-workspace">
    <header className="fo-heading"><div><p className="ap-kicker">Money / Payouts</p><h1>Organiser payouts</h1></div></header>
    {stageNotice && <p role="status">{stageNotice}</p>}
    {platformPicker && view && <PayoutStageQueue view={view} queue={queue} onReview={reviewRequest} onRefresh={payoutChanged} />}
    {showPicker && <div className="po-picker">
      <div><h2>Organisation</h2><p>Manage banking, event balances and payout history.</p></div>
      <label className="lw-field"><span className="ap-visually-hidden">Organisation</span>
        <SearchableDropdown value={organisation} onChange={event => { setReviewTarget(null); setEventDraft(null); setOrganisation(event.target.value); }} disabled={!replyForScope?.rows}>
          <option value="">Choose an organisation</option>{(replyForScope?.rows || []).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </SearchableDropdown>
      </label>
    </div>}
    {showPicker && !replyForScope && <p role="status">Loading organisations…</p>}
    {showPicker && replyForScope?.error && <p role="alert">{replyForScope.error} <button className="ap-secondary" onClick={() => setRetry(n => n + 1)}>Retry organisations</button></p>}
    {selected && <OrganisationPayouts key={`${userId}:${scopeId}:${scope.platform}:${selected}:${reviewTarget?.id || ''}`} client={client} session={session}
      organisationId={selected} platform={scope.platform} revision={refreshRevision} view={view}
      reviewTarget={String(reviewTarget?.eventId) === String(eventId) ? reviewTarget : null} onPayoutChange={payoutChanged}
      selectedEventId={eventId} amount={draft?.amount || ''} uncertain={attempts.get(attemptKey(eventId))}
      onEventChange={id => setEventDraft({ key:draftKey, eventId:id, amount:'' })}
      onAmountChange={value => setEventDraft({ key:draftKey, eventId, amount:value })} onAttemptChange={updateAttempt} />}
  </section>;
}
