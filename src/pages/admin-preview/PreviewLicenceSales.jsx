import { useTableSort } from './useTableSort.jsx';
import { useEffect, useState } from 'react';
import { ChevronRight, Download } from 'lucide-react';
import SearchableDropdown from '../../components/SearchableDropdown';
import { southAfricanToday } from '../../utils/licenseReporting';
import { downloadLicenseSalesWorkbook } from '../../utils/licenseSalesExport.admin.js';
import { licenseCsvCell, licenseDate } from './licenseData';

const number = value => Number(value || 0).toLocaleString('en-ZA');
const categories = [
  ['new_full', 'New Full'],
  ['renewals', 'Full renewals'],
  ['temporary', 'Temporary'],
];

const monthLabel = new Intl.DateTimeFormat('en-ZA', { month:'short', year:'numeric', timeZone:'Africa/Johannesburg' });

export function MonthlyLicenceTable({ label, series, metric, metricTitle, detailColumns }) {
  const table = useTableSort([
    ['Month', 'month'], [metricTitle, metric], ...detailColumns.map(([key, title]) => [title, key]),
  ]);
  const peak = Math.max(1, ...series.map(row => Number(row[metric]) || 0));
  return (
    <table aria-label={label}>
      <thead><tr>{table.headers}</tr></thead>
      <tbody>{table.order([...series].sort((a, b) => b.month.localeCompare(a.month))).map(row => <tr key={row.month}>
        <th scope="row"><time dateTime={row.month.slice(0,7)}>{monthLabel.format(new Date(row.month))}</time></th>
        <td><div className="lw-sales-value">
          <svg aria-hidden="true" viewBox={`0 0 ${peak} 1`} preserveAspectRatio="none">
            <rect width={row[metric]} height="1" fill="currentColor" />
          </svg>
          <strong>{number(row[metric])}</strong>
        </div></td>
        {detailColumns.map(([key, title]) => <td key={key}>
          <span className="lw-month-label" aria-hidden="true">{title}</span>{number(row[key])}
        </td>)}
      </tr>)}</tbody>
    </table>
  );
}

export function LicenceSalesOverview({ read, years, year, onYearChange, onRegister, onTemporary, download }) {
  const [expanded, setExpanded] = useState(true);
  const table = useTableSort([
    ['Bought in', 'purchase_year'], ['Licence year', 'license_year'], ['New Full', 'new_full'],
    ['Renewed', row => Number(row.renewals_from_previous_year || 0) + Number(row.other_renewals || 0)], ['Total sold', 'total_sold'],
  ]);
  const [response, setResponse] = useState(null);
  const [retry, setRetry] = useState(0);
  const [selectedYear, setSelectedYear] = useState('');
  const key = `${year}:${retry}`;
  useEffect(() => {
    const request = new AbortController();
    read('license_sales_overview', { p_year: year ? Number(year) : null }, request.signal)
      .then(report => { if (!request.signal.aborted) setResponse({ key, report }); })
      .catch(error => { if (!request.signal.aborted) setResponse({ key, error: error.message }); });
    return () => request.abort();
  }, [key, year, read]);
  if (response?.key !== key) return <p role="status">Loading licence sales…</p>;
  if (response.error) return <section role="alert"><p>{response.error}</p><button className="ap-secondary" onClick={() => setRetry(n => n + 1)}>Retry sales overview</button></section>;

  const { report } = response;
  const cohorts = report.license_years || [];
  const purchases = cohorts.flatMap(group =>
    (group.purchase_years || []).map(row => ({ ...row, license_year: group.license_year })));
  const cohort = cohorts.find(row => String(row.license_year) === selectedYear)
    || cohorts.find(row => row.total_sold > 0) || cohorts[0];
  const periods = report.series || [];
  const register = (type, options) => onRegister({ type, ...options });
  const exportMonthly = () => {
    const rows = [
      ['Purchase month', 'New Full', 'Full renewals', 'Temporary', 'Total paid', 'Completed refunds'],
      ...periods.map(row => [row.month, row.new_full, row.renewals, row.temporary, row.total, row.refunded]),
    ];
    download('\uFEFF' + rows.map(row => row.map(licenseCsvCell).join(',')).join('\r\n'), `4M-licence-sales-${year || 'all-time'}.csv`);
  };

  return <section className="lw-sales-overview">
    <section className="lw-editor">
      <header className="lw-actions"><h3>Purchase year and licence year</h3><button className="ap-secondary" onClick={() => register('paid_full')}>View paid Full licences</button></header>
      <div className="lw-scroll"><table aria-label="Licence purchase cohorts"><thead><tr>{table.headers}</tr></thead>
        <tbody>{table.order(purchases).map(row => <tr key={`${row.license_year}-${row.purchase_year}`}>
          <td>{row.purchase_year}</td><td>{row.license_year}</td><td>{number(row.new_full)}</td>
          <td>{number(Number(row.renewals_from_previous_year || 0) + Number(row.other_renewals || 0))}</td><td>{number(row.total_sold)}</td>
        </tr>)}</tbody></table></div>
      <p>{number(report.complimentary)} complimentary · {number(report.refunded)} with completed refunds · {number(report.unverified_full)} Full records awaiting verification</p>
    </section>
    <div className="lw-actions"><p><strong>{number(report.all_time_temporary)}</strong> temporary licences sold across all purchase dates</p>
      <button className="ap-secondary" onClick={onTemporary}>View temporary sales</button></div>
    {cohort && <section className="lw-editor">
      <header className="lw-actions"><div><h2>{cohort.license_year} Full licences</h2><p>Paid purchases by coverage year · valid through {licenseDate(cohort.ends_on)}</p></div>
        <label className="lw-field"><span>Licence year</span><SearchableDropdown value={String(cohort.license_year)} onChange={e => setSelectedYear(e.target.value)}>
          {cohorts.map(row => <option key={row.license_year} value={String(row.license_year)}>{row.license_year}</option>)}
        </SearchableDropdown></label>
      </header>
      <div className="lw-sales-cards">{[
        ['All paid Full licences', 'total_sold', 'paid_full', {}],
        [`Renewals from ${cohort.license_year - 1}`, 'renewals_from_previous_year', 'renewal', { renewed_from_year: String(cohort.license_year - 1) }],
        ['New Full licences', 'new_full', 'new_full', {}],
      ].map(([label, field, type, extra]) => <button key={field} className="ap-secondary" onClick={() => register(type, { year: String(cohort.license_year), ...extra })}>
        <span>{label}</span><strong>{number(cohort[field])}</strong>
      </button>)}</div>
      <div className="lw-actions">{(cohort.purchase_years || []).map(row => <button type="button" className="ap-secondary" key={row.purchase_year}
        onClick={() => register('paid_full', { year: String(cohort.license_year), purchase_year: String(row.purchase_year) })}>
        Bought in {row.purchase_year} · {number(row.total_sold)} sold
      </button>)}</div>
      {cohort.other_renewals > 0 && <p>{number(cohort.other_renewals)} renewals from earlier Full licence years are included in the total.</p>}
      {(cohort.unverified > 0 || cohort.complimentary > 0) && <p>{number(cohort.complimentary)} complimentary · {number(cohort.unverified)} awaiting verified payment</p>}
    </section>}
    <header className="lw-actions"><div><h2>Sales by purchase date</h2><p>Across all licence years, including early purchases.</p></div>
      <label className="lw-field"><span>Bought in</span><SearchableDropdown value={year} onChange={event => onYearChange(event.target.value)}>
        <option value="">All years</option>{years.map(value => <option value={String(value)} key={value}>{value}</option>)}
      </SearchableDropdown></label>
    </header>
    <div className="lw-counts">{[['total_sold', 'Total paid licences'], ...categories].map(([field, label]) => <div key={field}><small>{label}</small><strong>{number(report[field])}</strong></div>)}</div>
    <section className="lw-months ap-section">
      <header className="lw-actions">
        <h3><button type="button" className="ap-collapse-title" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          Monthly purchases <ChevronRight size={16} /></button></h3>
        <button type="button" className="ap-secondary" onClick={exportMonthly} disabled={!periods.length}>
          <Download size={16} aria-hidden="true" />Export monthly sales
        </button>
      </header>
      {periods.length ? <>
        <MonthlyLicenceTable label="Monthly licence purchases" series={periods} metric="total"
          metricTitle="Total paid" detailColumns={[...categories, ['refunded', 'Refunded']]} />
        <footer>Refunded licences count towards total paid and appear in the month of purchase.</footer>
      </> : <p className="lw-empty" role="status">No monthly purchases found.</p>}
    </section>

  </section>;
}

export function LicenceFederationExport({ read, year, seasons, isCurrent, onClose }) {
  const today = southAfricanToday();
  const initialYear = year || today.slice(0, 4);
  const [form, setForm] = useState({
    from: `${initialYear}-01-01`, to: year && year !== today.slice(0,4) ? `${year}-12-31` : today,
    licenceYear: '', type: '',
  });
  const [status, setStatus] = useState({});
  const patch = (name, value) => { setForm(previous => ({ ...previous, [name]: value })); setStatus({}); };
  async function download(event) {
    event.preventDefault();
    if (status.busy) return;
    setStatus({ busy: true });
    try {
      const report = await read('license_federation_sales_export', {
        p_from: form.from, p_to: form.to, p_license_year: form.licenceYear ? Number(form.licenceYear) : null, p_type: form.type || null,
      });
      const downloaded = await downloadLicenseSalesWorkbook(report, {
        filename: `4M-federation-licence-sales-${form.from}-${form.to}.xlsx`,
        isCurrent,
      });
      if (downloaded && isCurrent()) setStatus({ message: `Excel prepared with ${number(report.total_sold)} licences.` });
    } catch (error) {
      if (isCurrent()) setStatus({ error: error.message || 'Could not prepare Excel.' });
    }
  }
  return <section className="lw-editor" aria-busy={status.busy}>
    <header className="lw-actions"><div><h2>Federation sales report</h2><p>Monthly totals, prices and individual sales.</p></div>
      <button className="ap-secondary" type="button" disabled={status.busy} onClick={onClose}>Close Excel export</button></header>
    <form onSubmit={download}>
      <div className="lw-filters">
        <label className="lw-field"><span>Bought from</span><input type="date" required max={form.to} value={form.from} onChange={e => patch('from', e.target.value)} /></label>
        <label className="lw-field"><span>Bought through</span><input type="date" required min={form.from} value={form.to} onChange={e => patch('to', e.target.value)} /></label>
        <label className="lw-field"><span>Licence year</span><SearchableDropdown value={form.licenceYear} onChange={e => patch('licenceYear', e.target.value)}>
          <option value="">All licence years</option>{seasons.map(season => <option key={season.year} value={String(season.year)}>{season.year}</option>)}
        </SearchableDropdown></label>
        <label className="lw-field"><span>Licence type</span><SearchableDropdown value={form.type} onChange={e => patch('type', e.target.value)}>
          <option value="">All paid licences</option><option value="full">Full · new and renewed</option><option value="new_full">New Full</option><option value="renewal">Full renewals</option><option value="temporary">Temporary</option>
        </SearchableDropdown></label>
      </div>
      <button className="ap-primary" disabled={status.busy || !form.from || !form.to || form.to < form.from}>{status.busy ? 'Preparing Excel…' : 'Download Excel (.xlsx)'}</button>
      {status.error && <p role="alert">{status.error}</p>}{status.message && <p role="status">{status.message}</p>}
    </form>
  </section>;
}
