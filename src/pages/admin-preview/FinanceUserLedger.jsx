import { ArrowLeft, ArrowRight, ArrowUpDown, ChevronDown, Download, RefreshCw, Search, Trash2 } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { loadUserLedger, requirePlatformLedger, verifyUserLedgerExport } from './financeUserLedgerData.js';
import { financeDate } from './financeOverviewData';
import { licenseCsvCell } from './licenseData';
import RecordLoading from './RecordLoading';
import './FinanceUserLedger.css';

const PAGE_SIZE = 20;
const rand = new Intl.NumberFormat('en-ZA', { style:'currency', currency:'ZAR' });
const cash = value => rand.format(value);
const columns = ['Date', 'Reference', 'Type', 'Event', 'Payment method', 'Status', 'Amount', 'Environment'];
const reportRow = row => [financeDate(row.created_at), row.reference, row.payment_type, row.calendar?.event_name, row.payment_method, row.status, row.amount, row.is_test ? 'Test' : 'Live / unspecified'];
function saveCsv(name, rows) {
  const file = new Blob(['\uFEFF', rows.map(row => row.map(licenseCsvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click(); URL.revokeObjectURL(url);
}

const displayDate = new Intl.DateTimeFormat('en-ZA', { year:'numeric', month:'short', day:'numeric', timeZone:'Africa/Johannesburg' });

function LedgerDate({ value }) {
  const date = financeDate(value);
  return date ? <time dateTime={date}>{displayDate.format(new Date(date))}</time> : '—';
}

function readable(value) {
  if (!value) return '—';
  return String(value).replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());
}

function PaymentReference({ value }) {
  if (!value) return null;
  const reference = String(value);
  if (reference.length <= 22) return <small className="fl-reference">{reference}</small>;
  return <details className="fl-reference">
    <summary aria-label={'Payment reference ' + reference}>
      {reference.slice(0, 10)}…{reference.slice(-7)}<ChevronDown aria-hidden="true" size={13}/>
    </summary>
    <code>{reference}</code>
  </details>;
}

function LedgerIdentity({ player }) {
  const initials = player.name?.trim().split(/\s+/).slice(0,2).map(part => part[0]).join('').toUpperCase();
  return <div className="fl-person">
    <span className="fo-avatar" aria-hidden="true">{initials || '—'}</span>
    <div><strong>{player.name || 'Unnamed player'}</strong><small>{player.email}</small></div>
  </div>;
}

function PaymentRow({ row, platform, busy, onReview }) {
  const event = row.calendar?.event_name;
  const tone = ({ success:'positive', failed:'danger', pending:'warning', refunded:'info' })[row.status] || 'neutral';
  return <tr>
    <td className="fl-date"><LedgerDate value={row.created_at} /></td>
    <td className="fl-payment">
      <strong>{event || readable(row.payment_type)}</strong>
      {event && <small>{readable(row.payment_type)}</small>}
      <PaymentReference value={row.reference}/>
    </td>
    <td className="fl-method">{readable(row.payment_method)}<small>{row.is_test ? 'Test' : 'Live / unspecified'}</small></td>
    <td className="fl-status"><span className={'ap-status ap-status--' + tone}>{readable(row.status)}</span></td>
    <td className="fl-money">{row.amount == null ? '—' : cash(row.amount)}</td>
    {platform && <td className="fl-actions">
      <button className="fl-delete" disabled={busy} onClick={() => onReview(row)}>
        <Trash2 size={15} aria-hidden="true"/>Delete record
      </button>
    </td>}
  </tr>;
}

export default function FinanceUserLedger({ session, client, ledgerScope, refreshRevision = 0 }) {
  const [response, setResponse] = useState(null);
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState({ field:'name', direction:1 });
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(null);
  const [review, setReview] = useState(null);
  const [retry, setRetry] = useState(0);
  const [action, setAction] = useState(null);
  const [exportKey, setExportKey] = useState(null);
  const work = useRef(null);
  const userId = session?.user?.id;
  const scopeKey = JSON.stringify(ledgerScope ?? null);
  const platform = ledgerScope?.mode === 'platform';
  const key = JSON.stringify([userId, scopeKey, refreshRevision, retry]);
  const reply = response?.key === key ? response : null;
  const exporting = exportKey === key;
  useEffect(() => {
    const controller = new AbortController();
    work.current = controller;
    loadUserLedger(client, userId, JSON.parse(scopeKey), controller.signal)
      .then(data => { if (!controller.signal.aborted) setResponse({ key, data }); })
      .catch(error => { if (!controller.signal.aborted) setResponse({ key, error:error.message }); });
    return () => controller.abort();
  }, [key, client, userId, scopeKey]);
  const users = useMemo(() => {
    if (!reply?.data) return [];
    const { players, payments:ledger } = reply.data;
    const payments = new Map();
    for (const row of ledger) {
      if (!payments.has(row.player_id)) payments.set(row.player_id, []);
      payments.get(row.player_id).push(row);
    }
    const search = filter.trim().toLowerCase();
    return players.filter(row => !search || [row.name, row.email].some(value => String(value || '').toLowerCase().includes(search))).map(row => {
      const entries = [...(payments.get(row.id) || [])].sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
      const collected = entries.filter(entry => entry.status === 'success' && !entry.is_test);
      return { ...row, entries, total: collected.reduce((sum, entry) => sum + Number(entry.amount || 0), 0), last: collected[0] || entries[0] };
    }).sort((a,b) => (sort.field==='name' ? String(a.name).localeCompare(String(b.name)) : a.total-b.total) * sort.direction);
  }, [reply, filter, sort]);
  const selectedPlayer = users.find(row => row.id === selected);
  const maxPage = Math.max(1, Math.ceil(users.length / PAGE_SIZE));
  const current = Math.min(page, maxPage);
  async function exportCsv(detailed) {
    if (!reply?.data || exporting || !work.current || work.current.signal.aborted) return;
    const { signal } = work.current;
    setExportKey(key);
    setAction(null);
    try {
      const { players, payments, eventIds } = reply.data;
      await verifyUserLedgerExport(client, userId, ledgerScope, eventIds, signal);
      signal.throwIfAborted();
      if (detailed) {
        const playerById = new Map(players.map(row => [row.id, row]));
        saveCsv('4M-detailed-payment-ledger.csv', [['Player','Email',...columns], ...payments.map(row =>
          [playerById.get(row.player_id)?.name, playerById.get(row.player_id)?.email, ...reportRow(row)])]);
      } else {
        saveCsv('4M-player-payments.csv', [['Name','Email','Collected (R)','Last payment'], ...users.map(row =>
          [row.name, row.email, row.total, financeDate(row.last?.created_at)])]);
      }
    } catch (error) {
      if (!signal.aborted) setAction({ error:error.message });
    } finally {
      setExportKey(previous => previous === key ? null : previous);
    }
  }

  async function removePayment() {
    if (!platform || !review || action?.busy) return;
    setAction({ busy:true });
    try {
      await requirePlatformLedger(client, userId);
      const result = await client.from('payments').delete().eq('id', review.id).eq('player_id', review.player_id).select('id').maybeSingle();
      if (result.error || result.data?.id !== review.id) throw new Error('The ledger record could not be deleted. Refresh and check your permissions.');
      setReview(null);
      setAction({ message:'Ledger record deleted.' });
      setRetry(value => value + 1);
    } catch (error) { setAction({ error: error.message }); }
  }
  return <section className="fo-root fl-ledger">
    <header className="fo-heading">
      <div><p className="ap-kicker">Money / Finance reports</p><h1>User ledger</h1>
        <p>Review individual payment records, including unsuccessful attempts.</p>
        {!platform && <p>{ledgerScope?.label}</p>}
      </div>
      <button className="ap-secondary" onClick={() => setRetry(value => value + 1)}><RefreshCw size={15} aria-hidden="true"/>Refresh ledger</button>
    </header>
    <div className="fl-toolbar">
      <label className="fo-search"><Search size={17} aria-hidden="true"/>
        <input type="search" aria-label="Search ledger players" value={filter} onChange={e => {
          setFilter(e.target.value); setPage(1); setSelected(null); setReview(null);
        }} placeholder="Search by name or email…"/>
      </label>
      <div className="fl-exports">
        <button className="ap-secondary" disabled={!reply?.data || exporting} onClick={() => exportCsv(false)}>
          <Download size={15} aria-hidden="true"/><span>Export player summary CSV</span>
        </button>
        <button className="ap-secondary" disabled={!reply?.data || exporting} onClick={() => exportCsv(true)}>
          <Download size={15} aria-hidden="true"/><span>Export detailed ledger CSV</span>
        </button>
      </div>
    </div>
    {action?.message && <p role="status">{action.message}</p>}{action?.error && <p role="alert">{action.error}</p>}
    {!reply && <RecordLoading label="Loading user ledger…" />}
    {reply?.error && <p role="alert">{reply.error}</p>}
    {reply?.data && !selectedPlayer && <section className="ap-section fl-panel">
      <table className="fl-users" aria-label="Players in ledger">
        <thead><tr>
          {['name','total'].map(field => <th key={field} className={field === 'total' ? 'fl-money' : ''}
            aria-sort={sort.field === field ? (sort.direction === 1 ? 'ascending' : 'descending') : 'none'}>
            <button className="fo-sort-button" onClick={() => setSort(value => ({
              field, direction:value.field === field ? -value.direction : field === 'name' ? 1 : -1,
            }))}>{field === 'name' ? 'Player' : 'Collected'}<ArrowUpDown size={14} aria-hidden="true"/></button>
          </th>)}
          <th>Last payment</th><th className="fl-actions">Action</th>
        </tr></thead>
        <tbody>{users.slice((current-1)*PAGE_SIZE,current*PAGE_SIZE).map(row => <tr key={row.id}>
          <td><LedgerIdentity player={row}/></td>
          <td className="fl-money">{cash(row.total)}</td>
          <td className="fl-last"><LedgerDate value={row.last?.created_at}/></td>
          <td className="fl-actions"><button className="ap-text-button" onClick={() => setSelected(row.id)}>View ledger<ArrowRight size={15} aria-hidden="true"/></button></td>
        </tr>)}</tbody>
      </table>
      {!users.length && <p className="fl-empty">No players match your search.</p>}
      <nav className="fo-pagination" aria-label="User ledger pages"><span>Page {current} of {maxPage}</span>
        <button className="ap-secondary" disabled={current===1} onClick={()=>setPage(current-1)}>Previous</button>
        <button className="ap-secondary" disabled={current===maxPage} onClick={()=>setPage(current+1)}>Next</button>
      </nav>
    </section>}
    {selectedPlayer && <section className="ap-section fl-panel">
      <header className="fl-summary">
        <LedgerIdentity player={selectedPlayer}/>
        <div><small>Records</small><strong>{selectedPlayer.entries.length}</strong></div>
        <div><small>Collected</small><strong>{cash(selectedPlayer.total)}</strong></div>
        <button className="ap-secondary" disabled={action?.busy} onClick={()=>{setSelected(null);setReview(null);}}>
          <ArrowLeft size={15} aria-hidden="true"/>Back to users
        </button>
      </header>
      <table className="fl-records" aria-label="Selected player payment records">
        <thead><tr><th>Date</th><th>Payment &amp; reference</th><th>Method &amp; environment</th><th>Status</th>
          <th className="fl-money">Amount</th>{platform && <th className="fl-actions">Action</th>}
        </tr></thead>
        <tbody>{selectedPlayer.entries.map(row => <Fragment key={row.id}>
          <PaymentRow row={row} platform={platform} busy={action?.busy} onReview={setReview}/>
          {platform && review && review.id === row.id && <tr className="fl-review"><td colSpan={6}>
            <section aria-label="Confirm payment record deletion">
              <div><h3>Delete payment record?</h3>
                <p>{review.reference || review.id} · {cash(review.amount)} · {readable(review.status)}. This permanently removes the ledger record.</p>
              </div>
              <div className="fo-report-actions">
                <button className="ap-secondary" disabled={action?.busy} onClick={() => setReview(null)}>Cancel</button>
                <button className="ap-primary" disabled={action?.busy} onClick={removePayment}>{action?.busy ? 'Deleting…' : 'Confirm delete'}</button>
              </div>
            </section>
          </td></tr>}
        </Fragment>)}</tbody>
      </table>
      {!selectedPlayer.entries.length && <p className="fl-empty">No payments recorded for this player.</p>}
    </section>}
  </section>;
}
