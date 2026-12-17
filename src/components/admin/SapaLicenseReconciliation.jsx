import { useTableSort } from '../../pages/admin-preview/useTableSort.jsx';
import { useEffect, useRef, useState } from 'react';
import { Download, Plus, RefreshCw, X } from 'lucide-react';
import { licenseRpc } from '../../utils/licenses';
import { southAfricanToday } from '../../utils/licenseReporting';

const monthFormat = new Intl.DateTimeFormat('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dateFormat = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const count = new Intl.NumberFormat('en-ZA');
const monthLabel = value => monthFormat.format(new Date(value));
const money = cents => currency.format(cents / 100);
const rands = cents => (cents / 100).toFixed(2);
const cents = value => Math.round(Number(value) * 100);
const input = 'license-input';
const secondary = 'license-button license-button-secondary';
const primary = 'license-button license-button-primary';

function downloadCsv(filename, rows) {
  const cell = value => {
    const text = typeof value === 'string' && /^[\s]*[=+@-]/.test(value) ? "'" + value : String(value ?? '');
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const csv = rows.map(row => row.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function downloadSales(report) {
  downloadCsv(`4M-SAPA-Full-license-sales-${report.year}.csv`, [
    ['Purchase month', 'New Full', 'Renewals', 'Total Full', 'Rate per license (ZAR)', 'Due (ZAR)',
      'Paid (ZAR)', 'Balance (ZAR)', 'Completed refunds', 'Full sales by license year', 'Sales through'],
    ...report.months.map(row => [
      row.month.slice(0, 7), row.new_full, row.renewals, row.total, report.rate_cents / 100,
      row.due_cents / 100, row.paid_cents / 100, row.balance_cents / 100, row.refunded,
      row.license_years.map(year => `${year.license_year}: ${year.new_full} new + ${year.renewals} renewed`).join(' / '),
      report.through,
    ]),
  ]);
}

function downloadPayments(report) {
  downloadCsv(`4M-SAPA-payment-record-${report.year}.csv`, [
    ['Date paid', 'Amount paid (ZAR)', 'Bank reference', 'Purchase month allocations', 'Recorded at (UTC)', 'Payment record ID'],
    ...report.payments.map(payment => [
      payment.paid_on, payment.amount_cents / 100, payment.bank_reference,
      payment.allocations.map(item => `${item.purchase_month.slice(0, 7)}: R${rands(item.amount_cents)}`).join(' / '),
      payment.recorded_at, payment.id,
    ]),
  ]);
}

function PaymentForm({ payment, today, onCancel, onSaved, rpc }) {
  const [paidOn, setPaidOn] = useState(today);
  const [total, setTotal] = useState(payment.amount);
  const [reference, setReference] = useState('');
  const [allocations, setAllocations] = useState([
    { id: 0, month: payment.month, amount: payment.amount },
  ]);
  const nextId = useRef(1);
  const firstInput = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [allocationError, setAllocationError] = useState('');
  const allocationGroup = useRef(null);
  const allocated = allocations.reduce((sum, item) => sum + cents(item.amount), 0);

  useEffect(() => { firstInput.current?.focus(); }, []);

  function updateAllocation(id, change) {
    setAllocationError('');
    setAllocations(rows => rows.map(row => row.id === id ? { ...row, ...change } : row));
  }

  function addAllocation() {
    const id = nextId.current++;
    setAllocationError('');
    setAllocations(rows => [...rows, { id, month: '', amount: '' }]);
  }

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    const uniqueMonths = new Set(allocations.map(item => item.month));
    const problem = uniqueMonths.size !== allocations.length ? 'Use each purchase month once.'
      : allocated !== cents(total) ? 'The allocated amounts must add up to the amount paid.' : '';
    if (problem) {
      setAllocationError(problem);
      allocationGroup.current?.querySelector('input')?.focus();
      return;
    }
    setBusy(true);
    setError('');
    try {
      await rpc('record_sapa_license_payment', {
        p_id: payment.id,
        p_paid_on: paidOn,
        p_amount_cents: cents(total),
        p_reference: reference.trim() || null,
        p_allocations: allocations.map(item => ({
          purchase_month: `${item.month}-01`,
          amount_cents: cents(item.amount),
        })),
      });
      onSaved();
    } catch (failure) {
      setError(failure?.message || 'The payment could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="license-surface" aria-labelledby="sapa-record-title">
      <div className="license-panel-heading">
        <div><h3 id="sapa-record-title">Record a SAPA payment</h3><p>Enter a transfer you have already made to SAPA.</p></div>
      </div>
      <form onSubmit={save} className="px-5 pb-5 sm:px-6" aria-busy={busy}>
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <label className="license-field"><span>Date paid</span>
              <input ref={firstInput} className={input} required type="date" min="2026-01-01" max={today}
                value={paidOn} onChange={event => setPaidOn(event.target.value)} />
            </label>
            <label className="license-field"><span>Amount paid (R)</span>
              <input className={input} required type="number" inputMode="decimal" min="0.01" max="21474836.47" step="0.01"
                value={total} onChange={event => { setTotal(event.target.value); setAllocationError(''); }} />
            </label>
            <label className="license-field"><span>Bank reference (optional)</span>
              <input className={input} maxLength={120} value={reference} onChange={event => setReference(event.target.value)} />
            </label>
          </div>
          <fieldset ref={allocationGroup} className="min-w-0 space-y-3" aria-describedby={allocationError ? 'sapa-allocation-error' : undefined}>
            <legend className="mb-2 text-sm font-medium">Allocate to purchase months</legend>
            {allocations.map((item, index) => (
              <div className="grid items-end gap-2 sm:gap-4" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto' }} key={item.id}>
                <label className="license-field"><span>Purchase month <span className="sr-only">{index + 1}</span></span>
                  <input className={input} required type="month" min="2026-01" max={today.slice(0, 7)}
                    aria-invalid={allocationError ? true : undefined}
                    aria-describedby={allocationError ? 'sapa-allocation-error' : undefined}
                    value={item.month} onChange={event => updateAllocation(item.id, { month: event.target.value })} />
                </label>
                <label className="license-field"><span>Allocated amount (R) <span className="sr-only">for purchase month {index + 1}</span></span>
                  <input className={input} required type="number" inputMode="decimal" min="0.01" max="21474836.47" step="0.01"
                    value={item.amount} onChange={event => updateAllocation(item.id, { amount: event.target.value })} />
                </label>
                {allocations.length > 1 && <button className="license-icon-button" type="button" aria-label={`Remove purchase month ${index + 1}`}
                  onClick={() => { setAllocations(rows => rows.filter(row => row.id !== item.id)); setAllocationError(''); }}>
                  <X size={16} aria-hidden="true" />
                </button>}
              </div>
            ))}
            {allocationError && <p id="sapa-allocation-error" className="text-sm text-amber-200">{allocationError}</p>}
            <button className="license-text-button" type="button" onClick={addAllocation} disabled={allocations.length >= 120}>
              <Plus size={16} aria-hidden="true" /> Add purchase month
            </button>
          </fieldset>
          <p className="license-muted text-sm">{money(allocated)} allocated of {money(cents(total))} paid</p>
          {error && <p role="alert" className="license-error">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primary}>{busy ? 'Saving payment…' : 'Save payment'}</button>
            <button type="button" className={secondary} onClick={onCancel}>Cancel</button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}

function MonthlySales({ report, today, onRecord, recording }) {
  const table = useTableSort([
    ['Purchase month', 'month'],
    ...[
      ['New Full', 'new_full'], ['Renewals', 'renewals'], ['Total Full', 'total'], ['Due to SAPA', 'due_cents'],
      ['Paid to SAPA', 'paid_cents'], ['Balance', 'balance_cents'],
    ].map(([label, field]) => [label, field, { className: 'numeric' }]),
  ]);
  return (
    <section className="license-surface" aria-labelledby="sapa-sales-title">
      <div className="license-panel-heading flex-wrap">
        <div>
          <h3 id="sapa-sales-title">Full license sales by purchase month</h3>
          <p>{money(report.rate_cents)} per verified Full sale · through {dateFormat.format(new Date(report.through))}</p>
        </div>
        <button type="button" className={secondary} onClick={() => downloadSales(report)}>
          <Download size={15} aria-hidden="true" /> Sales CSV
        </button>
      </div>
      <div className="license-table-scroll" role="region" aria-label="Monthly sales table" tabIndex={0}>
        <table className="license-table" aria-labelledby="sapa-sales-title">
          <thead>
            <tr>{table.headers}</tr>
          </thead>
          <tbody>
            {table.order(report.months).map(row => (
              <tr key={row.month}>
                <td>
                  <strong className="whitespace-nowrap">{monthLabel(row.month)}</strong>
                  {row.month.slice(0, 7) === today.slice(0, 7) && <p className="license-muted mt-1 text-xs">Month in progress</p>}
                  {row.license_years.length > 0 && (
                    <details className="license-muted mt-1 text-xs">
                      <summary className="cursor-pointer whitespace-nowrap">By license year</summary>
                      {row.license_years.map(year => <p key={year.license_year} className="mt-1 whitespace-nowrap">
                        {year.license_year} · {count.format(year.new_full)} new + {count.format(year.renewals)} renewed
                      </p>)}
                    </details>
                  )}
                </td>
                <td className="numeric">{count.format(row.new_full)}</td>
                <td className="numeric">{count.format(row.renewals)}</td>
                <td className="numeric license-table-emphasis">
                  {count.format(row.total)}
                  {row.refunded > 0 && <p className="mt-1 whitespace-nowrap text-xs text-amber-200">{row.refunded} with refunds</p>}
                </td>
                <td className="numeric whitespace-nowrap">{money(row.due_cents)}</td>
                <td className="numeric whitespace-nowrap">{money(row.paid_cents)}</td>
                <td className="numeric whitespace-nowrap">
                  {row.balance_cents > 0 ? (
                    <button type="button" className="license-text-button" disabled={recording}
                      aria-label={`Record payment for ${monthLabel(row.month)}, ${money(row.balance_cents)} due`}
                      onClick={event => onRecord(row, event.currentTarget)}>{money(row.balance_cents)} due</button>
                  ) : row.balance_cents < 0 ? (
                    <span className="text-amber-200">{money(-row.balance_cents)} overpaid</span>
                  ) : row.total > 0 ? <span>Reconciled</span> : <span className="license-muted">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="license-table-note">Early purchases count in the month they were paid. Sales with completed refunds stay in the gross total and are flagged for review. Balances use the SAPA payments recorded here.</p>
    </section>
  );
}

function PaymentHistory({ report, onRecord, recording }) {
  const table = useTableSort([
    ['Date paid', 'paid_on'], ['Amount paid', 'amount_cents', { className: 'numeric' }],
    ['Bank reference', 'bank_reference'], ['Allocated to purchase months', row => row.allocations.map(item => item.purchase_month)],
  ]);
  return (
    <section className="license-surface" aria-labelledby="sapa-payments-title">
      <div className="license-panel-heading flex-wrap">
        <div><h3 id="sapa-payments-title">SAPA payment record</h3><p>Transfers paid in {report.year} or allocated to its purchases.</p></div>
        <div className="flex flex-wrap gap-2">
          {report.payments.length > 0 && <button type="button" className={secondary} onClick={() => downloadPayments(report)}>
            <Download size={15} aria-hidden="true" /> Payments CSV
          </button>}
          <button type="button" className={primary} disabled={recording} onClick={event => onRecord(null, event.currentTarget)}>
            <Plus size={16} aria-hidden="true" /> Record payment
          </button>
        </div>
      </div>
      {!report.payments.length ? <p className="license-empty">No SAPA payments recorded for this year.</p> : (
        <div className="license-table-scroll" role="region" aria-label="Payment history table" tabIndex={0}>
          <table className="license-table" aria-labelledby="sapa-payments-title">
            <thead><tr>{table.headers}</tr></thead>
            <tbody>{table.order(report.payments).map(payment => (
              <tr key={payment.id}>
                <td className="whitespace-nowrap">{dateFormat.format(new Date(payment.paid_on))}</td>
                <td className="numeric whitespace-nowrap license-table-emphasis">{money(payment.amount_cents)}</td>
                <td className="break-all">{payment.bank_reference || '—'}</td>
                <td><ul className="space-y-1 whitespace-nowrap">{payment.allocations.map(item => (
                  <li key={item.purchase_month}>{monthLabel(item.purchase_month)} · {money(item.amount_cents)}</li>
                ))}</ul></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function SapaLicenseReconciliation({ rpc = licenseRpc }) {
  const today = southAfricanToday();
  const currentYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(currentYear);
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState(null);
  const [payment, setPayment] = useState(null);
  const [status, setStatus] = useState('');
  const trigger = useRef(null);
  const heading = useRef(null);
  const loading = response?.year !== year || response?.revision !== revision;
  const report = loading ? null : response?.report;
  const error = loading ? '' : response?.error;

  useEffect(() => {
    let active = true;
    rpc('sapa_license_reconciliation', { p_year: year })
      .then(data => { if (active) setResponse({ year, revision, report: data }); })
      .catch(failure => { if (active) setResponse({ year, revision, error: failure?.message || 'Try refreshing the report.' }); });
    return () => { active = false; };
  }, [year, revision, rpc]);

  function refresh() {
    setRevision(value => value + 1);
  }

  function startPayment(row, button) {
    trigger.current = button;
    setStatus('');
    setPayment({
      id: crypto.randomUUID(),
      month: row?.month.slice(0, 7) ?? (year === currentYear ? today.slice(0, 7) : `${year}-12`),
      amount: row ? rands(row.balance_cents) : '',
    });
  }

  function closePayment() {
    setPayment(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  function paymentSaved() {
    setPayment(null);
    setStatus('SAPA payment saved.');
    heading.current?.focus();
    refresh();
  }

  return (
    <section className="space-y-4" aria-labelledby="sapa-reconciliation-title">
      <div className="license-purchase-heading flex-wrap">
        <div><h2 ref={heading} tabIndex={-1} id="sapa-reconciliation-title">SAPA reconciliation</h2>
          <p>Monthly Full license sales and payments to SAPA</p></div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="license-year-select">Purchase year
            <select className={input} value={year} disabled={!!payment} onChange={event => setYear(Number(event.target.value))}>
              {Array.from({ length: currentYear - 2026 + 1 }, (_, index) => currentYear - index).map(option => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          </label>
          <button type="button" className={secondary} disabled={loading || !!payment} onClick={refresh}>
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
        </div>
      </div>
      <p role="status" className={status ? 'license-muted text-sm' : 'sr-only'}>{status}</p>
      {loading && <p className="license-loading" role="status">Loading SAPA reconciliation…</p>}
      {error && <div className="license-error" role="alert"><strong>SAPA reconciliation could not load</strong><p>{error}</p></div>}
      {report && <>
        {payment && <PaymentForm key={payment.id} payment={payment} today={today} onCancel={closePayment} onSaved={paymentSaved} rpc={rpc} />}
        <MonthlySales report={report} today={today} onRecord={startPayment} recording={!!payment} />
        <PaymentHistory report={report} onRecord={startPayment} recording={!!payment} />
      </>}
    </section>
  );
}
