import { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock3, RefreshCw } from 'lucide-react';
import { organisationBanking } from './reviewOrganisationBanking.js';
import { verifyPayoutIdentity } from './payoutOperations.js';
import RecordLoading from './RecordLoading.jsx';

const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Johannesburg', day: 'numeric', month: 'short', year: 'numeric' });

// The inbox gives us IDs and a total. The existing list operation is scoped to
// one organisation. Stop once all outstanding requests have been located.
async function loadPending(client, userId, organisations, count, requestIds, signal) {
  await verifyPayoutIdentity(client, { user: { id: userId } }, signal);
  const pending = new Map();
  const expected = requestIds ? requestIds.split(',') : [];
  let incomplete = false;
  for (let start = 0; start < organisations.length; start += 4) {
    signal.throwIfAborted();
    await Promise.all(organisations.slice(start, start + 4).map(async org => {
      let result;
      try {
        result = await organisationBanking('list', org.id, {}, client);
      } catch {
        incomplete = true;
        return;
      }
      if (result?.can_process !== true || !Array.isArray(result.requests)) throw new Error('Payout list unavailable');
      for (const row of result.requests) {
        if (row.status !== 'pending') continue;
        if (!row.id || !row.event_id || !(Number(row.amount) > 0) || !Number.isFinite(Date.parse(row.created_at))) {
          incomplete = true;
          continue;
        }
        pending.set(row.id, {
          id: row.id, eventId: row.event_id, eventName: row.event_name || `Event #${row.event_id}`,
          organisationId: org.id, organisationName: org.name, amount: Number(row.amount), created: row.created_at,
        });
      }
    }));
    if (pending.size >= count && expected.every(id => pending.has(id))) break;
  }
  const rows = [...pending.values()].sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
  return { rows, incomplete: incomplete || rows.length !== count || expected.some(id => !pending.has(id)) };
}

export default function PendingPayouts({ client, userId, organisations, count, requestIds, onReview, onRefresh }) {
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState(null);
  // Ignore unrelated inbox updates, including marks as read.
  const key = JSON.stringify([userId, count, requestIds, revision]);
  const current = snapshot?.key === key && snapshot.organisations === organisations && snapshot.client === client ? snapshot : null;
  useEffect(() => {
    if (!organisations || !count) return;
    const controller = new AbortController();
    const save = result => {
      if (!controller.signal.aborted) setSnapshot({ key, organisations, client, ...result });
    };
    loadPending(client, userId, organisations, count, requestIds, controller.signal)
      .then(save).catch(() => save({ error: true }));
    return () => controller.abort();
  }, [client, userId, organisations, count, requestIds, key]);

  const refresh = () => { setRevision(n => n + 1); onRefresh?.(); };
  const loading = count === undefined || (count > 0 && !current);
  return <section className="po-queue" aria-label="Pending payout requests" data-private="true">
    <header className="po-section-header">
      <h2>{count === 0 ? <CheckCircle2 size={19} /> : <Clock3 size={19} />}Pending requests</h2>
      <button type="button" className="ap-text-button" onClick={refresh} disabled={loading}><RefreshCw size={15} />Refresh</button>
    </header>
    {loading && <RecordLoading label="Checking payout requests…" detail="Matching requests to organisations and events." />}
    {count === 0 && <p role="status">No payout requests are waiting for review.</p>}
    {(count === null || current?.error || current?.incomplete) && <p role="alert">Couldn’t verify the full list. Refresh or choose an organisation below.</p>}
    {current?.rows?.length > 0 && <ul>
      {current.rows.map(row => <li key={row.id}>
        <div className="po-request-name"><strong>{row.eventName}</strong><span>{row.organisationName}</span></div>
        <div><small>Requested</small><time dateTime={row.created}>{date.format(new Date(row.created))}</time></div>
        <div className="po-amount"><small>Amount requested</small><strong>{currency.format(row.amount)}</strong></div>
        <button className="ap-secondary" type="button" aria-label={`Review ${row.eventName} for ${row.organisationName}`} onClick={() => onReview(row)}>Review <ArrowRight size={15} /></button>
      </li>)}
    </ul>}
  </section>;
}
