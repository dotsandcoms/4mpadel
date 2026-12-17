import { useTableSort } from './useTableSort.jsx';
import { useEffect, useId, useMemo, useState } from 'react';
import { clubRequestName } from './nativeClubLeague.js';
import { canWaiveClubFee, clubFeeMoney, clubFeeStatus, issueClubFee, loadClubFees, parseClubFeeAmount, voidClubFee } from './nativeClubLeagueFees.js';
import { useEventOperation } from './useEventOperation.js';

function ClubFeeReview({ context, session, review, onSaved, onClose }) {
  const title = useId();
  const waive = Boolean(review.fee);
  const entryName = waive ? review.fee.entryName : clubRequestName(review.request);
  const payerName = waive ? review.fee.payerName : review.request.players.find(player => player.id === review.payerId).name;
  const amount = clubFeeMoney(waive ? review.fee.amountCents : review.amountCents);
  const { bindDialog, busy, error, result, close, run } = useEventOperation({ ...context, session, onSaved, onClose });
  return <dialog className="ap-payment-dialog ap-league-dialog" ref={bindDialog} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>{context.event.event_name}</p><h2 id={title}>{waive ? 'Waive Club League fee' : 'Review Club League fee'}</h2></div>
      <button type="button" className="ap-icon-button" aria-label="Close fee review" disabled={busy} onClick={close}>×</button></header>
    <form onSubmit={event => {
      event.preventDefault();
      run(({ isCurrent, onAttempt }) => waive
        ? voidClubFee({ ...context, isCurrent }, review.fee, onAttempt)
        : issueClubFee({ ...context, isCurrent }, review, onAttempt));
    }}>
      {result ? <p role="status">{waive ? 'Fee waived.' : 'Fee issued. The payer can open checkout from the event page.'}</p> : <>
        <div className="ap-club-report-summary"><strong>{entryName}</strong><p>Round {waive ? review.fee.round : review.round} · {payerName} · {amount}</p></div>
        <p>{waive ? 'The player’s fee will be closed.' : 'The selected player can pay this one-off fee from the event page.'}</p>
      </>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{result ? 'Done' : error ? 'Close and refresh' : 'Cancel'}</button>
        {!result && <button type="submit" className="ap-primary" disabled={busy || Boolean(error)}>
          {busy ? 'Saving…' : waive ? 'Confirm waiver' : 'Issue fee'}
        </button>}
      </footer>
    </form>
  </dialog>;
}

export default function NativeClubLeagueFees({ client, session, scopeId, event, signup = null, mayIssue = false, onReloadSignup, readOnly = false }) {
  const table = useTableSort([
    ['Entry', row => [row.entryName, row.round]], ['Payer', 'payerName'], ['Amount', 'amountCents'],
    ['Status', row => clubFeeStatus[row.status]], ['Payment reference', 'paymentReference'],
  ]);
  const actorId = session?.user?.id;
  const context = useMemo(() => ({ client, actorId, scopeId, event }), [client, actorId, scopeId, event]);
  const [version, setVersion] = useState(0);
  const [view, setView] = useState(null);
  const [draft, setDraft] = useState({ requestId: '', payerId: '', amount: '' });
  const [validation, setValidation] = useState('');
  const [review, setReview] = useState(null);
  const current = view?.context === context && view.version === version ? view : null;
  const refresh = () => setVersion(value => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    const show = state => { if (!controller.signal.aborted) setView({ context, version, ...state }); };
    const timeout = setTimeout(() => { show({ error: 'Loading Club League fees took too long.' }); controller.abort(); }, 25000);
    loadClubFees({ ...context, signal: controller.signal }).then(fees => show({ fees }))
      .catch(error => show({ error: error.message })).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [context, version]);

  if (current?.fees === null) return null;
  const fees = current?.fees ?? [];
  const feeRequests = new Set(fees.filter(fee => fee.status !== 'void').map(fee => fee.requestId));
  const approved = signup?.requests.filter(request => request.status === 'approved' && !feeRequests.has(request.id)) ?? [];
  const request = approved.find(item => item.id === draft.requestId);
  const canSetFee = !readOnly && Boolean(current?.fees && mayIssue && approved.length);
  const publicEvent = event.is_visible !== false && (event.registration_access ?? 'public') === 'public'
    && (event.sanction_status ?? 'approved') === 'approved';
  const onlinePayments = event.allow_payments === true && event.paystack_subaccount_checkout === true
    && (event.payment_method ?? 'platform') === 'platform';
  const canIssue = canSetFee && onlinePayments && publicEvent;
  const scopedReview = review?.context === context ? review : null;
  const edit = changes => { setDraft(previous => ({ ...previous, ...changes })); setValidation(''); };
  function reviewIssue(event) {
    event.preventDefault();
    if (!request || !request.players.some(player => player.id === draft.payerId)) return;
    try {
      setReview({ context, request, payerId: draft.payerId, round: signup.round, amountCents: parseClubFeeAmount(draft.amount) });
    } catch (error) { setValidation(error.message); }
  }
  return <section className="ap-section ap-league-panel" aria-label="Club League fees">
    <header><div><h3>Club League fees</h3><p>One fee for a specific approved entry and its chosen payer.</p></div>
      {current && <button type="button" className="ap-secondary" onClick={refresh}>{current.error ? 'Retry fee history' : 'Refresh fees'}</button>}</header>
    {!current && <p role="status">Checking Club League fees…</p>}
    {current?.error && <p role="alert">{current.error}</p>}
    {canIssue && <form className="ap-league-planner" onSubmit={reviewIssue}>
      <h4>Issue an entry fee</h4>
      <div className="ap-league-grid">
        <label>Approved entry<select required value={request?.id ?? ''} onChange={event => {
          const entry = approved.find(item => item.id === event.target.value);
          edit({ requestId: event.target.value, payerId: entry?.players.length === 1 ? entry.players[0].id : '' });
        }}>
          <option value="">Choose an approved entry</option>
          {approved.map(item => <option value={item.id} key={item.id}>{clubRequestName(item)}</option>)}
        </select></label>
        <label>Payer<select required disabled={!request} value={draft.payerId} onChange={event => edit({ payerId: event.target.value })}>
          <option value="">Choose a player</option>
          {request?.players.map(player => <option value={player.id} key={player.id}>{player.name}</option>)}
        </select></label>
        <label>Total fee (R)<input required inputMode="decimal" maxLength={13} value={draft.amount} onChange={event => edit({ amount: event.target.value })}/></label>
      </div>
      {validation && <p role="alert">{validation}</p>}
      <button type="submit" className="ap-primary" disabled={!draft.payerId || !draft.amount.trim()}>Review fee</button>
    </form>}
    {canSetFee && !publicEvent && <p>Make the approved Club League public to issue fees.</p>}
    {canSetFee && publicEvent && !onlinePayments && <p>Enable online payments and link an organiser Paystack subaccount to issue fees.</p>}
    {current?.fees && (fees.length ? <div className="ap-league-table" tabIndex={0} aria-label="Club League fee history">
      <table><thead><tr>{table.headers}{!readOnly && <th scope="col">Actions</th>}</tr></thead>
        <tbody>{table.order(fees).map(fee => <tr key={fee.id}>
          <th scope="row">{fee.entryName} · Round {fee.round}</th><td>{fee.payerName}</td><td>{clubFeeMoney(fee.amountCents)}</td>
          <td>{clubFeeStatus[fee.status]}</td><td>{fee.paymentReference || '—'}</td>
          {!readOnly && <td>{canWaiveClubFee(fee) && <button className="ap-secondary" type="button"
            aria-label={`Waive fee for ${fee.entryName}`} onClick={() => setReview({ context, fee })}>Waive fee</button>}</td>}
        </tr>)}</tbody>
      </table>
    </div> : <p>No Club League fees have been issued.</p>)}
    {scopedReview && <ClubFeeReview context={context} session={session} review={scopedReview} onSaved={fee => {
      setView(previous => previous?.context === context && previous.version === version && previous.fees ? {
        ...previous, fees: [fee, ...previous.fees.filter(item => item.id !== fee.id)],
      } : previous);
      edit({ requestId: '', payerId: '', amount: '' });
    }} onClose={({ refresh: reload }) => {
      setReview(null);
      if (reload) { refresh(); onReloadSignup?.(); }
    }}/>}
  </section>;
}
