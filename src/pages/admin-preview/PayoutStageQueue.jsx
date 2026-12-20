import { ArrowRight, CheckCircle2, Clock3, RefreshCw } from 'lucide-react';
import RecordLoading from './RecordLoading.jsx';

const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Johannesburg', day: 'numeric', month: 'short', year: 'numeric' });

const stages = {
  requests: {
    status: 'pending',
    title: 'Payout requests awaiting approval',
    dateField: 'created_at',
    dateLabel: 'Requested',
    empty: 'No payout requests are waiting for approval.',
  },
  pending: {
    status: 'approved',
    title: 'Pending payouts',
    dateField: 'approved_at',
    dateLabel: 'Approved',
    empty: 'No approved payouts are waiting to be paid.',
  },
  settled: {
    status: 'paid',
    title: 'Settled payouts',
    dateField: 'resolved_at',
    dateLabel: 'Settled',
    empty: 'No payout requests have been settled.',
  },
};

export default function PayoutStageQueue({ view, queue, onReview, onRefresh }) {
  const stage = stages[view];
  const settled = view === 'settled';
  const rows = queue?.requests?.filter(row => row.status === stage.status) || [];
  const dateValue = row => row[stage.dateField];
  rows.sort((a, b) => settled
    ? (Date.parse(dateValue(b)) || 0) - (Date.parse(dateValue(a)) || 0)
    : (Date.parse(dateValue(a)) || 0) - (Date.parse(dateValue(b)) || 0));
  const StatusIcon = settled ? CheckCircle2 : Clock3;

  return <section className="po-queue" aria-label={stage.title} data-stage={view} data-private="true">
    <header className="po-section-header">
      <h2><StatusIcon size={19} />{stage.title}</h2>
      <button type="button" className="ap-text-button" onClick={onRefresh} disabled={!queue}><RefreshCw size={15} />Refresh</button>
    </header>
    {!queue && <RecordLoading label="Loading payouts…" />}
    {queue?.error && <p role="alert">Couldn’t load the payouts. Refresh to try again.</p>}
    {queue?.requests && !rows.length && <p role="status">{stage.empty}</p>}
    {rows.length > 0 && <ul>
      {rows.map(row => {
        const eventName = row.event_name || `Event #${row.event_id}`;
        const organisationName = row.organisation_name || 'Organisation unavailable';
        const timestamp = dateValue(row);
        const amount = settled ? row.paid_amount : row.amount;
        return <li key={row.id}>
          <div className="po-request-name"><strong>{eventName}</strong><span>{organisationName}</span></div>
          <div><small>{stage.dateLabel}</small>{Number.isFinite(Date.parse(timestamp))
            ? <time dateTime={timestamp}>{date.format(new Date(timestamp))}</time>
            : <span>Date unavailable</span>}</div>
          <div className="po-amount"><small>{settled ? 'Amount paid' : 'Amount requested'}</small><strong>{Number(amount) > 0 ? currency.format(amount) : 'Amount unavailable'}</strong></div>
          <button className="ap-secondary" type="button" aria-label={`Review ${eventName} for ${organisationName}`} onClick={() => onReview(row)}>Review <ArrowRight size={15} /></button>
        </li>;
      })}
    </ul>}
  </section>;
}
