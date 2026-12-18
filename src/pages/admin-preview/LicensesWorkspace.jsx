import { ChevronRight as ExpandIcon } from 'lucide-react';
import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import { BadgeCheck, Ban, CalendarDays, Download, FileSpreadsheet, IdCard, RefreshCw, TimerOff } from 'lucide-react';
import React,{useEffect,useRef,useState} from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {supabase} from '../../supabaseClient';
import SearchableDropdown from '../../components/SearchableDropdown';
import SapaLicenseReconciliation from '../../components/admin/SapaLicenseReconciliation';
import '../../components/admin/license-dashboard.css';
import {currentLicenseYear,licenseStartDate,licenseLabel,licenseDate,licenseTimestamp,licenseMoney,licenseSource,readLicenseRpc,loadLicenseSeasons,loadTemporaryLicenseOptions,listLicenseArgs,fullLicensePrice,licenseReviewPayload,exportLicenseRegister,licenseCsvCell,writeLicenseReview,recordSapaLicensePayment} from './licenseData';
import { coverageStatus, groupLicensePayments, southAfricanToday } from '../../utils/licenseReporting';
import { hasTenantMembership } from '../../../supabase/functions/_shared/admin-finance-access.mjs';
import { LicenceFederationExport, LicenceSalesOverview, MonthlyLicenceTable } from './PreviewLicenceSales';
import { licencePlayerId, usePlayerLicences } from './usePlayerLicences';
import './LicensesWorkspace.css';

const QuickPlayerDrawer = React.lazy(() => import('./QuickPlayerDrawer'));

function Field({label,children}){return <label className="lw-field"><span>{label}</span>{children}</label>;}
function Select({label,value,onChange,options}){return <Field label={label}><SearchableDropdown value={value} onChange={e=>onChange(e.target.value)}>{options.map(([id,title])=><option key={id} value={id}>{title}</option>)}</SearchableDropdown></Field>;}
function Table({ sort, children, label }) {
  return <div className="lw-scroll"><RecordTable sort={sort} aria-label={label}>{children}</RecordTable></div>;
}

function LicenceRegisterSummary({ year, result }) {
  return <section className="lw-register-summary" aria-label="Licence register summary">
    <dl className="lw-register-counts">
      <div className="lw-count-total"><dt><IdCard aria-hidden="true" size={17} />{year || 'All years'} licences</dt><dd>{result?.total ?? '—'}</dd></div>
      {[
        ['active', 'Active', <BadgeCheck aria-hidden="true" size={17} />], ['upcoming', 'Upcoming', <CalendarDays aria-hidden="true" size={17} />],
        ['expired', 'Expired', <TimerOff aria-hidden="true" size={17} />], ['revoked', 'Revoked', <Ban aria-hidden="true" size={17} />],
      ].map(([status, label, icon]) => <div className={`lw-count-${status}`} key={status}>
        <dt>{icon}{label}</dt><dd>{result?.counts?.[status] ?? '—'}</dd>
      </div>)}
    </dl>
  </section>;
}

function RegisterPageButtons({ page, pageSize, total, loading, onPage }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const visible = [...new Set([0, page - 1, page, page + 1, pages - 1])]
    .filter(index => index >= 0 && index < pages).sort((a, b) => a - b);
  return <nav className="lw-actions" aria-label="Licence register pages" aria-busy={loading}>
    <span>Page {page + 1} of {pages}</span>
    <button type="button" className="ap-secondary" aria-label="Previous page" disabled={page === 0 || loading}
      onClick={() => onPage(page - 1)}>Previous</button>
    {visible.map((index, position) => <React.Fragment key={index}>
      {position > 0 && index - visible[position - 1] > 1 && <span aria-hidden="true">…</span>}
      <button type="button" className={page === index ? 'ap-primary' : 'ap-secondary'} aria-label={`Page ${index + 1}`}
        aria-current={page === index ? 'page' : undefined} disabled={loading} onClick={() => onPage(index)}>{index + 1}</button>
    </React.Fragment>)}
    <button type="button" className="ap-secondary" aria-label="Next page" disabled={page + 1 >= pages || loading}
      onClick={() => onPage(page + 1)}>Next</button>
  </nav>;
}

function Status({value}){return <span className={`lw-status lw-status-${value}`}>{value||'Unknown'}</span>;}
const purchaseDate = row => row.source === 'complimentary' ? row.granted_on : row.purchased_on;
function Purchased({row}){return <>{licenseDate(purchaseDate(row))}<small>{row.source==='complimentary'?'Complimentary grant':!row.purchased_on?'Payment match needed':''}</small></>;}
function download(text,name){const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8;'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();URL.revokeObjectURL(url);}
function Review({ value, onBack, onConfirm }) {
  const [status, setStatus] = useState({});
  const pending = useRef(false);
  const confirm = async () => {
    if (pending.current) return;
    pending.current = true;
    setStatus({ busy: true });
    try {
      await onConfirm(value);
    } catch (error) {
      setStatus({ error: error.message || 'Could not save the licence change.' });
    } finally {
      pending.current = false;
    }
  };
  return <section className="lw-review" aria-busy={status.busy}>
    <h3>Confirm licence change</h3>
    <dl>{Object.entries(value.p_input).map(([key,val])=><React.Fragment key={key}><dt>{key.replaceAll('_',' ')}</dt><dd>{String(val??'None')}</dd></React.Fragment>)}</dl>
    {status.error && <p role="alert">{status.error}</p>}
    <div className="lw-actions">
      <button type="button" className="ap-secondary" disabled={status.busy} onClick={onBack}>Back to editing</button>
      <button type="button" className="ap-primary" disabled={status.busy} onClick={confirm}>{status.busy ? 'Saving…' : 'Confirm and save'}</button>
    </div>
  </section>;
}
const temporaryPrice = data => Number(data.config.temp_license_price ?? 120);

function ChangeForm({action,row,player,seasons,loadTemporary,onClose,onConfirm}){
  const offered = seasons.filter(season => !season.archived_at);
  const [form,setForm]=useState(()=>{
    const year = offered.find(season => Number(season.year) === currentLicenseYear())?.year || offered[0]?.year || '';
    return { license_type: row?.license_type || 'full', year, event_id: '', source: 'manual', amount: fullLicensePrice(player.licenses || [], offered, year), payment_method: 'eft', receipt: '', reason: '' };
  });
  const [review,setReview]=useState(null),[error,setError]=useState('');
  const [temporary, setTemporary] = useState(null);
  const needsEvent = action === 'grant' && form.license_type === 'temporary';
  const useTemporary = needsEvent && !temporary;
  useEffect(() => {
    if (!useTemporary) return;
    const controller = new AbortController();
    loadTemporary(controller.signal, true).then(data => {
      if (controller.signal.aborted) return;
      setTemporary({ data });
      setForm(current => current.license_type === 'temporary' ? { ...current, amount: temporaryPrice(data) } : current);
    }).catch(error => { if (!controller.signal.aborted) setTemporary({ error: error.message }); });
    return () => controller.abort();
  }, [loadTemporary, useTemporary]);
  const patch=p=>setForm(f=>({...f,...p}));
  const price=year=>fullLicensePrice(player.licenses||[],seasons,year);
  return <aside className="lw-editor"><header className="lw-actions"><h3>{action==='grant'?'Add licence':action==='revoke'?'Revoke coverage':'Restore coverage'}</h3><button className="ap-secondary" onClick={onClose} disabled={Boolean(review)}>Close editor</button></header>{row&&<p>{licenseLabel(row)}</p>}{review?<Review value={review} onBack={()=>setReview(null)} onConfirm={onConfirm}/>:<form onSubmit={e=>{e.preventDefault();try{setReview(licenseReviewPayload(action,form,player.player_id||player.id,row));}catch(err){setError(err.message);}}}>
    {action==='grant'&&<div className="lw-fields"><Select label="Licence type" value={form.license_type} onChange={value=>patch({license_type:value,amount:value==='temporary' ? (temporary?.data ? temporaryPrice(temporary.data) : '') : price(form.year)})} options={ [['full','Full annual'],['temporary','Temporary event']] }/>
    {form.license_type==='full'?<Select label="Calendar year" value={form.year} onChange={year=>patch({year:Number(year),amount:price(year)})} options={offered.length ? offered.map(season => [season.year, String(season.year)]) : [['', 'No years offered']]}/>: temporary?.data
      ? <Field label="Event"><SearchableDropdown required value={form.event_id} onChange={e=>patch({event_id:e.target.value})}><option value="">Select event</option>{temporary.data.events.map(e=><option key={e.id} value={e.id}>{e.event_name}</option>)}</SearchableDropdown></Field>
      : temporary?.error ? <p role="alert">{temporary.error} <button type="button" className="ap-secondary" onClick={() => setTemporary(null)}>Retry event options</button></p>
        : <p role="status">Loading temporary licence options…</p>}
    <Select label="Source" value={form.source} onChange={source=>patch({source})} options={ [['manual','Manual payment received'],['complimentary','Complimentary']] }/>
    {form.source==='manual' && (!needsEvent || temporary?.data) && <><Field label="Amount (R)"><input required type="number" min="0.01" step="0.01" value={form.amount} onChange={e=>patch({amount:e.target.value})}/></Field><Select label="Method" value={form.payment_method} onChange={payment_method=>patch({payment_method})} options={ [['eft','EFT'],['cash','Cash']] }/><Field label="Receipt / bank reference"><input value={form.receipt} onChange={e=>patch({receipt:e.target.value})}/></Field></>}
    </div>}
    <Field label="Reason for change"><textarea required value={form.reason} onChange={e=>patch({reason:e.target.value})}/></Field>{action==='revoke'&&<p>Revocation keeps payment history; it does not refund money. Refunds are handled in Finance.</p>}{error&&<p role="alert">{error}</p>}<button className="ap-primary" disabled={action==='grant' && (needsEvent ? !temporary?.data || !form.event_id : !form.year)}>Review {action==='grant'?'licence':action}</button>
  </form>}</aside>;
}
const isTemporaryPayment = payment => ['temp_license', 'temporary_license'].includes(payment.payment_type);

const paymentTitle = payment => payment.bundled ? 'Event checkout with licence' : isTemporaryPayment(payment) ? 'Temporary licence' : 'Full licence';

function LicencePaymentHistory({ payments }) {
  const table = useTableSort([
    ['Paid / recorded', row => Date.parse(row.created_at)], ['Payment', row => [paymentTitle(row), row.license_year]],
    ['Method', 'payment_method'], ['Amount', row => row.bundled ? row.checkout_amount ?? row.amount : row.amount], ['Status', 'status'],
  ]);
  const groups = groupLicensePayments(payments);
  return <section aria-labelledby="licence-payment-history-heading">
    <h3 id="licence-payment-history-heading">Licence payments</h3>
    <Table label="Licence payments" sort={table}>
      {table.order(groups).map(payment => {
        const currency = payment.currency || 'ZAR';
        const hasCheckoutTotal = payment.bundled && payment.checkout_amount != null;
        const amount = hasCheckoutTotal ? payment.checkout_amount : payment.amount;
        const title = paymentTitle(payment);
        return <tr key={payment.id}>
          <td>{licenseTimestamp(payment.created_at)}</td>
          <td>{title}{payment.license_year ? ` · ${payment.license_year}` : ''}{payment.is_test && <strong> · Test</strong>}
            {payment.event_name && <small>{payment.event_name}</small>}
            <small>{payment.linked ? 'Linked to licence' : 'Historical payment record'}</small>
            <details><summary>Payment references</summary>
              <small>Checkout <code>{payment.reference || payment.id}</code></small>
              {payment.allocations.map(allocation => <small key={allocation.id}>Licence portion <code>{allocation.reference || allocation.id}</code></small>)}
            </details>
          </td>
          <td>{payment.payment_method || '—'}</td>
          <td>{licenseMoney(amount,currency)}
            {payment.bundled && <small>{hasCheckoutTotal ? 'Checkout total' : 'Recorded event amount'}</small>}
            {hasCheckoutTotal && payment.split_recorded && <small>Event entry portion {licenseMoney(payment.amount,currency)}</small>}
            {payment.allocations.length > 0 && <details><summary>Licence allocations</summary>
              {payment.allocations.map(allocation => <small key={allocation.id}>
                {isTemporaryPayment(allocation) ? 'Temporary licence' : 'Full licence'} · {licenseMoney(allocation.amount,allocation.currency || currency)} · {allocation.status}
              </small>)}
            </details>}
          </td>
          <td><Status value={payment.status}/></td>
        </tr>;
      })}
    </Table>
    {!groups.length && <p>No licence payments found.</p>}
    <p>All matching records are shown, including failed, test and historical payments. Splits or duplicates do not issue extra coverage.</p>
  </section>;
}

function PlayerPanel({data,seasons,loadTemporary,onBack,onConfirm}) {
  const table = useTableSort([
    ['Licence', licenseLabel], ['Purchased / granted', row => Date.parse(purchaseDate(row))],
    ['Coverage', row => [licenseStartDate(row), row.ends_on]], ['Status', row => coverageStatus(row)], ['Review action'],
  ]);
  const [editor,setEditor]=useState(null);
  return <>
  <button className="ap-secondary" onClick={onBack}>All licences</button><header className="lw-actions"><div><h2>{data.name}</h2><p>{data.email}</p><strong>{data.license_number||'No licence number yet'}</strong></div><button className="ap-primary" disabled={!seasons} onClick={()=>setEditor({action:'grant'})}>Add licence — review</button></header>
  {editor&&<ChangeForm key={`${editor.action}-${editor.row?.id||''}`} {...editor} player={data} seasons={seasons || []} loadTemporary={loadTemporary} onClose={()=>setEditor(null)} onConfirm={onConfirm}/>}
  <section><h3>Coverage</h3><Table label="Player licence coverage" sort={table}>{table.order(data.licenses || []).map(row=><tr key={row.id}><td>{licenseLabel(row)}<small>{licenseSource(row.source)}</small></td><td><Purchased row={row}/></td><td>{licenseDate(licenseStartDate(row))}<small>to {licenseDate(row.ends_on)}</small></td><td><Status value={coverageStatus(row)}/></td><td><button className="ap-secondary" onClick={()=>setEditor({action:row.status==='revoked'?'restore':'revoke',row})}>{row.status==='revoked'?'Restore':'Revoke'} — review</button></td></tr>)}</Table>{!data.licenses?.length&&<p>No licences on file.</p>}</section>
  <LicencePaymentHistory payments={data.payments} />
  <details><summary>Change history ({data.history?.length||0})</summary>{(data.history||[]).map(h=><article className="lw-history" key={h.id}><strong>{h.action?.replaceAll('_',' ')}</strong><p>{h.reason}</p><small>{h.actor_email||'System'} · {licenseTimestamp(h.created_at)}</small></article>)}</details>
  </>;}

function PlayerLicenceDetails({ playerId, read, seasons, loadTemporary, onBack, onConfirm }) {
  const result = usePlayerLicences(playerId, read);
  if (result?.error) return <><p role="alert">{result.error}</p><button className="ap-secondary" onClick={onBack}>All licences</button></>;
  if (!result) return <p role="status">Loading player licences…</p>;
  return <PlayerPanel data={result.data} seasons={seasons} loadTemporary={loadTemporary} onBack={onBack} onConfirm={onConfirm} />;
}

function Settings({options,onConfirm}){
  const [seasons,setSeasons]=useState(options.seasons),[temp,setTemp]=useState({price:options.config.temp_license_price??120,sales_open:options.config.temp_license_enabled??true}),[reason,setReason]=useState(''),[year,setYear]=useState(currentLicenseYear()+2),[review,setReview]=useState(null),[error,setError]=useState('');
  const edit=(index,key,value)=>setSeasons(rows=>rows.map((s,i)=>i===index?{...s,[key]:value}:s));
  const preview=(action,input)=>{
    setError('');
    try { setReview(licenseReviewPayload(action,{...input,reason})); }
    catch (failure) { setError(failure.message); }
  };
  if(review)return <Review value={review} onBack={()=>setReview(null)} onConfirm={onConfirm}/>;
  return <section><h2>Sales and prices</h2><p>New Full and renewal prices are separate. Renewals are for previous Full holders. Coverage starts on purchase or the configured date, whichever is later.</p><Field label="Reason for settings changes"><input value={reason} onChange={e=>setReason(e.target.value)}/></Field>
    {error&&<p role="alert">{error}</p>}
    {seasons.map((s,i)=>s.archived_at ? null : <section className="lw-editor" key={s.year}><h3>{s.year} Full</h3><div className="lw-fields">{[['price','New Full (R)','number'],['renewal_price','Renewal (R)','number'],['coverage_starts_on','Coverage can start from','date']].map(([key,label,type])=><Field key={key} label={label}><input type={type} min={type==='number'?'0.01':undefined} step={type==='number'?'0.01':undefined} value={s[key]??(key==='renewal_price'?500:`${s.year}-01-01`)} onChange={e=>edit(i,key,e.target.value)}/></Field>)}<label className="lw-check"><input type="checkbox" checked={!!s.sales_open} onChange={e=>edit(i,'sales_open',e.target.checked)}/>Open for purchases</label></div><button className="ap-secondary" disabled={!reason.trim()} onClick={()=>preview('save_season',s)}>Review {s.year} settings</button> <button type="button" className="ap-secondary" disabled={!reason.trim()} onClick={()=>preview('archive_season',{year:s.year})}>Remove {s.year} from offerings</button></section>)}
    <div className="lw-actions"><Field label="Add calendar year"><input type="number" min="2026" max="2200" value={year} onChange={e=>setYear(Number(e.target.value))}/></Field><button className="ap-secondary" disabled={!reason.trim()||year<2026||year>2200||seasons.some(s=>Number(s.year)===year)} onClick={()=>preview('save_season',{year,price:650,renewal_price:500,coverage_starts_on:`${year}-01-01`,sales_open:false})}>Review new year</button><p>New years start with sales closed.</p></div>
    {seasons.some(s=>s.archived_at)&&<details><summary>Removed licence years</summary>{seasons.filter(s=>s.archived_at).map(s=><div className="lw-actions" key={s.year}><span>{s.year} Full · existing coverage retained</span><button type="button" className="ap-secondary" disabled={!reason.trim()} onClick={()=>preview('restore_season',{year:s.year})}>Restore {s.year} offering</button></div>)}</details>}
    <section className="lw-editor"><h3>Temporary event</h3><div className="lw-fields"><Field label="Price (R)"><input type="number" min="0.01" step="0.01" value={temp.price} onChange={e=>setTemp(t=>({...t,price:e.target.value}))}/></Field><label className="lw-check"><input type="checkbox" checked={!!temp.sales_open} onChange={e=>setTemp(t=>({...t,sales_open:e.target.checked}))}/>Open for purchases</label></div><button className="ap-secondary" disabled={!reason.trim()} onClick={()=>preview('save_temporary',temp)}>Review temporary settings</button></section>
  </section>;
}
function LicenseSettings({ seasons, seasonError, loadTemporary, onConfirm }) {
  const [reply, setReply] = useState(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loadTemporary(controller.signal)
      .then(data => { if (!controller.signal.aborted) setReply({ retry, config: data.config }); })
      .catch(error => { if (!controller.signal.aborted) setReply({ retry, error: error.message }); });
    return () => controller.abort();
  }, [loadTemporary, retry]);
  const settings = reply?.retry === retry ? reply : null;
  if (settings?.error) return <p role="alert">{settings.error} <button className="ap-secondary" onClick={()=>setRetry(n=>n+1)}>Retry licence settings</button></p>;
  if (seasons && settings?.config) return <Settings options={{ seasons, config:settings.config }} onConfirm={onConfirm} />;
  return !seasonError && <p role="status">Loading licence settings…</p>;
}

const licenceCount = value => Number(value ?? 0).toLocaleString('en-ZA');

function MonthlySales({ report, metric, onMetric }) {
  const [expanded, setExpanded] = useState(true);
  const series = report.series || [];
  const monthly = metric === 'sold';
  const other = monthly ? 'cumulative' : 'sold';
  const detailColumns = [[other, monthly ? 'Cumulative' : 'Sold'], ['refunded', 'Refunded'], ['complimentary', 'Complimentary']];
  return <section className="lw-months ap-section">
    <header className="lw-actions">
      <h3><button type="button" className="ap-collapse-title" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        Temporary sales history <ExpandIcon size={16} /></button></h3>
      <div role="group" aria-label="Chart" className="lw-metric">
        <button type="button" aria-pressed={monthly} onClick={() => onMetric('sold')}>Monthly</button>
        <button type="button" aria-pressed={!monthly} onClick={() => onMetric('cumulative')}>Cumulative</button>
      </div>
    </header>
    <MonthlyLicenceTable label="Monthly temporary sales" series={series} metric={metric}
      metricTitle={monthly ? 'Sold' : 'Cumulative'} detailColumns={detailColumns} />
    {!series.length && <p className="lw-empty" role="status">No licence sales in this period. Try a wider date range.</p>}
    <footer>
      <p>Paid sales include successful, non-test payments dated in South Africa. Refunds appear against the original month and stay in gross sales. Complimentary licences are counted separately.</p>
      {(report.legacy_without_payment > 0 || report.unattributed > 0) && <div className="lw-sales-notes">
        {report.legacy_without_payment > 0 && <span>Legacy records excluded without payment evidence <b>{licenceCount(report.legacy_without_payment)}</b></span>}
        {report.unattributed > 0 && <span>Paid records missing player or event details <b>{licenceCount(report.unattributed)}</b></span>}
      </div>}
    </footer>
  </section>;
}

function Sales({ read }) {
  const [range, setRange] = useState({ from: '', to: '' });
  const [metric, setMetric] = useState('sold');
  const [state, setState] = useState(null);
  const { from, to } = range;
  const invalidRange = Boolean(from && to && to < from);
  const current = state?.range === range ? state : null;
  const report = current?.report;

  useEffect(() => {
    if (invalidRange) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      read('temporary_license_sales_report', { p_from: from || null, p_to: to || null }, controller.signal)
        .then(value => { if (!controller.signal.aborted) setState({ range, report: value }); })
        .catch(error => { if (!controller.signal.aborted) setState({ range, error: error.message }); });
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [from, to, range, invalidRange, read]);

  const setDates = (start, end) => {
    setRange(previous => previous.from === start && previous.to === end ? previous : { from: start, to: end });
  };
  const selectThisYear = () => {
    const today = southAfricanToday();
    setDates(`${today.slice(0, 4)}-01-01`, today);
  };
  const exportMonthly = () => {
    const rows = [
      ['Month', 'Paid temporary licences', 'Cumulative paid licences', 'With completed refunds', 'Complimentary'],
      ...(report.series || []).map(row => [row.month, row.sold, row.cumulative, row.refunded, row.complimentary]),
    ];
    download('\uFEFF' + rows.map(row => row.map(licenseCsvCell).join(',')).join('\r\n'), '4M-temporary-license-sales.csv');
  };

  return <section className="lw-history"><header className="lw-actions"><div><h2>Temporary licence sales over time</h2><p>One paid licence per player, per event. Multiple divisions and split payments count once.</p></div><button type="button" className="ap-secondary" disabled={!report} onClick={exportMonthly}><Download size={16} aria-hidden="true" />Export monthly sales</button></header>
    <div className="lw-filters">
      <Field label="From"><input type="date" value={from} onChange={event => setDates(event.target.value, to)} /></Field>
      <Field label="To"><input type="date" value={to} onChange={event => setDates(from, event.target.value)}
        aria-invalid={invalidRange || undefined} aria-describedby={invalidRange ? 'lw-sales-range-error' : undefined} /></Field>
      <button type="button" className="ap-secondary" onClick={selectThisYear}>This year</button>
      <button type="button" className="ap-secondary" onClick={() => setDates('', '')}>All time</button>
    </div>
    {invalidRange && <p id="lw-sales-range-error" role="alert">Choose an end date on or after the start date.</p>}
    {!invalidRange && !current && <p role="status">Loading sales history…</p>}
    {current?.error && <p role="alert">{current.error}</p>}
    {report&&<><div className="lw-counts">{[['All-time sold',report.all_time_sold],['Sold in date range',report.sold],['With completed refunds',report.refunded],['Complimentary in range',report.complimentary]].map(([label,value])=><div key={label}><small>{label}</small><strong>{Number(value||0).toLocaleString('en-ZA')}</strong></div>)}</div>
    <MonthlySales report={report} metric={metric} onMetric={setMetric} /></>}
  </section>;
}

function LicenseWorkspaceContent({session,permissions,canOpenPlayers,scopeId='all',client=supabase,refreshRevision=0}) {
  const table = useTableSort([
    ['Player', 'name'], ['Licence', licenseLabel], ['Licence year', 'season_year'],
    ['Purchased', row => Date.parse(purchaseDate(row))], ['Coverage', row => [licenseStartDate(row), row.ends_on]],
    ['Status', 'status'], ['Source', row => licenseSource(row.source)],
  ], { pageOnly: true });
  const location = useLocation(), navigate = useNavigate();
  const playerParams = new URLSearchParams(location.search).getAll('license_player');
  const playerId = playerParams.length === 1 ? licencePlayerId(playerParams[0]) : null;
  const invalidPlayer = playerParams.length > 0 && !playerId;
  function playerLocation(id) {
    const search = new URLSearchParams(location.search);
    if (id) search.set('license_player', id);
    else search.delete('license_player');
    return { pathname: location.pathname, search: search.toString(), hash: location.hash };
  }
  const closePlayer = () => navigate(playerLocation(null), { replace: true, state: location.state });
  const [profile, setProfile] = useState(null);
  const [tab,setTab]=useState('register');
  const [filters,setFilters]=useState(()=>({year:String(currentLicenseYear()),type:'',status:'',source:'',search:'',purchase_year:'',renewed_from_year:'',page:0,page_size:50}));
  const [register,setRegister]=useState(null),[seasonsReply,setSeasonsReply]=useState(null);
  const [lookup,setLookup]=useState(''),[lookupReply,setLookupReply]=useState(null);
  const [exporting,setExporting]=useState(null),[exportError,setExportError]=useState(null),[retry,setRetry]=useState(0);
  const requestedSearch=useRef('');
  const [salesYear,setSalesYear]=useState(String(currentLicenseYear()));
  const [showExport,setShowExport]=useState(false),[notice,setNotice]=useState('');
  const userId=session?.user?.id,identity=useRef({});
  const version = `${refreshRevision}:${retry}`;
  const showRegister = tab === 'register' && !playerParams.length;
  const read=React.useCallback((name,args,signal)=>readLicenseRpc(client,{user:{id:userId}},scopeId,name,args,signal),[client,userId,scopeId]);
  const loadTemporary = React.useCallback((signal, includeEvents) =>
    loadTemporaryLicenseOptions(client, { user: { id: userId } }, scopeId, signal, includeEvents), [client, scopeId, userId]);
  const sapaRpc = React.useCallback((name, args) => {
    const signal = identity.current.signal;
    if (name === 'sapa_license_reconciliation') return read(name, args, signal);
    if (name === 'record_sapa_license_payment') {
      return recordSapaLicensePayment(client, { user: { id: userId } }, scopeId, args, signal);
    }
    throw Error('Unknown SAPA reconciliation action.');
  }, [client, read, scopeId, userId]);
  useEffect(() => {
    const controller = new AbortController();
    identity.current = { signal: controller.signal };
    loadLicenseSeasons(client, { user: { id: userId } }, scopeId, controller.signal)
      .then(data => { if (!controller.signal.aborted) setSeasonsReply({ version, data }); })
      .catch(error => { if (!controller.signal.aborted) setSeasonsReply({ version, error: error.message }); });
    return () => { controller.abort(); identity.current = {}; };
  }, [client, userId, scopeId, version]);
  useEffect(() => {
    if (!showRegister) return;
    const controller = new AbortController();
    const fetchPage = () => {
      requestedSearch.current = filters.search;
      read('manage_license', listLicenseArgs(filters), controller.signal)
        .then(result => { if (!controller.signal.aborted) setRegister({ version, filters, result }); })
        .catch(error => { if (!controller.signal.aborted) setRegister({ version, filters, error: error.message }); });
    };
    let timer;
    if (filters.search !== requestedSearch.current) timer = setTimeout(fetchPage, 200);
    else fetchPage();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [read, showRegister, version, filters]);
  const searchPlayer = lookup.trim();
  useEffect(() => {
    if (!showRegister || searchPlayer.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => read('manage_license', { p_action:'players', p_input:{ search:searchPlayer } }, controller.signal)
      .then(rows => { if (!controller.signal.aborted) setLookupReply({ version, searchPlayer, rows }); })
      .catch(error => { if (!controller.signal.aborted) setLookupReply({ version, searchPlayer, error:error.message }); }), 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [read, showRegister, version, searchPlayer]);
  const patch=change=>setFilters(f=>({
    ...f,...change,
    ...('year' in change && !('renewed_from_year' in change) ? { renewed_from_year:'' } : {}),
    ...('type' in change && change.type!=='renewal' ? { renewed_from_year:'' } : {}), page:0,
  }));
  const applyCohort = change => {
    patch({ year:'', type:'', status:'', source:'', search:'', purchase_year:'', renewed_from_year:'', ...change });
    setTab('register');
  };
  const saveReview = async value => {
    const token = identity.current;
    await writeLicenseReview(client, session, scopeId, value, token.signal);
    if (identity.current !== token) return;
    setNotice('Licence changes saved.');
    setRetry(n => n + 1);
  };
  const exportToken = identity.current;
  const seasonOptions = seasonsReply?.version === version ? seasonsReply : null;
  const seasons = seasonOptions?.data;
  const activeRegister = register?.version === version && register.filters === filters ? register : null;
  const result = activeRegister?.result;
  const activeLookup = lookupReply?.version === version && lookupReply.searchPlayer === searchPlayer ? lookupReply : null;
  const salesYears = [...new Set([currentLicenseYear(), ...(seasons || []).map(row => Number(row.year))])].sort((a,b)=>b-a);
  const registerYears = [...new Set([filters.year, ...(seasons || []).map(row => String(row.year))])]
    .filter(Boolean).sort((a,b)=>Number(b)-Number(a));
  const exportCsv = async () => {
    const token = identity.current;
    setExporting(version);
    setExportError(null);
    try {
      const csv = await exportLicenseRegister(client, session, scopeId, filters, token.signal);
      if (identity.current === token) download(csv,'4M-licenses.csv');
    } catch (error) {
      if (identity.current === token) setExportError({ version, message:error.message });
    } finally {
      if (identity.current === token) setExporting(null);
    }
  };
  return <section className="lw-root"><header className="lw-actions ap-page-heading"><div><p className="ap-kicker">Players / Licences</p><h1>Licences</h1><p>Player coverage and payment records</p></div>{!playerParams.length&&<div className="lw-actions"><button className="ap-secondary" disabled={exporting===version||!result} onClick={exportCsv}><Download size={16} aria-hidden="true"/>{exporting===version?'Exporting…':'Export CSV'}</button><button className="ap-primary" disabled={!seasons} aria-expanded={showExport} onClick={()=>setShowExport(value=>!value)}><FileSpreadsheet size={16} aria-hidden="true"/>Export Excel</button><button className="ap-secondary" onClick={()=>setRetry(n=>n+1)}><RefreshCw size={16} aria-hidden="true"/>Refresh licences</button></div>}</header>
    {notice&&<p role="status">{notice}</p>}
    {showExport&&seasons&&<LicenceFederationExport read={read} year={salesYear} seasons={seasons} isCurrent={()=>identity.current===exportToken} onClose={()=>setShowExport(false)}/>}
    {seasonOptions?.error&&<p role="alert">Licence years could not be loaded. {seasonOptions.error} <button className="ap-secondary" onClick={()=>setRetry(n=>n+1)}>Retry licence years</button></p>}
    {exportError?.version===version&&<p role="alert">{exportError.message}</p>}
    {invalidPlayer ? <><p role="alert">This licence link does not identify one player.</p><button className="ap-secondary" onClick={closePlayer}>All licences</button></>
      : playerId ? <PlayerLicenceDetails key={`${playerId}:${version}`} playerId={playerId} read={read} seasons={seasons} loadTemporary={loadTemporary} onBack={closePlayer} onConfirm={saveReview}/>
      : <>
    <nav className="lw-tabs" aria-label="Licence management">{[['overview','Overview'],['register','Register'],['sapa','SAPA reconciliation'],['sales','Temporary sales history'],['settings','Sales and prices']].map(([id,label])=><button data-tour-tab={label} key={id} aria-current={tab===id?'page':undefined} onClick={()=>setTab(id)}>{label}</button>)}</nav>
    {tab==='sapa'?<div className="license-workspace lw-sapa"><SapaLicenseReconciliation rpc={sapaRpc}/></div>:tab==='overview'?<LicenceSalesOverview key={retry} read={read} years={salesYears} year={salesYear} onYearChange={setSalesYear} onRegister={applyCohort} onTemporary={()=>setTab('sales')} download={download}/>:tab==='settings'?<LicenseSettings key={version} seasons={seasons} seasonError={seasonOptions?.error} loadTemporary={loadTemporary} onConfirm={saveReview}/>:tab==='sales'?<Sales key={version} read={read}/>:<>
    <LicenceRegisterSummary year={filters.year} result={result}/>
    <div className="lw-sales-cards" aria-label="Current licence breakdown">{[
      ['total','Current licences',''],['full','Full licences','full'],['temporary','Temporary licences','temporary'],['renewals','Renewed Full','renewal'],
    ].map(([key,label,type])=><button type="button" key={key} className="ap-secondary" onClick={()=>applyCohort({ type, status:'current' })}><span>{label}</span><strong>{result?.current_counts?.[key]??'—'}</strong></button>)}</div>
    <div className="lw-register-table">
    <div className="lw-filters"><Field label="Search register"><input value={filters.search} placeholder="Name, email or licence number…" onChange={e=>patch({search:e.target.value})}/></Field>{[
      ['year','Year',[['','All years'],...registerYears.map(year=>[year,year])]],['purchase_year','Bought in',[['','All years'],...salesYears.map(year=>[String(year),String(year)])]],['type','Type',[['','All types'],['full','Full'],['paid_full','Paid Full sales'],['new_full','New Full sales'],['temporary','Temporary'],['renewal','Full renewals']]],['status','Status',[['','All statuses'],['current','Current · including upcoming'],...['active','upcoming','expired','revoked'].map(s=>[s,s])]],['source','Payment source',[['','All sources'],...['payment','manual','complimentary','legacy'].map(s=>[s,licenseSource(s)])]]
    ].map(([key,label,choices])=><Select key={key} label={label} value={filters[key]} onChange={value=>patch({[key]:value})} options={choices}/>)}</div>
    {(filters.purchase_year||filters.renewed_from_year)&&<div className="lw-actions">{filters.renewed_from_year&&<p>Renewed from {filters.renewed_from_year}</p>}<button type="button" className="ap-secondary" onClick={()=>patch({purchase_year:'',renewed_from_year:''})}>Clear purchase filters</button></div>}
    <Table label="Licence register" sort={table}>{table.order(result?.rows || []).map(row => {
      const id = licencePlayerId(row.player_id);
      const to = id && playerLocation(id);
      const openProfile = canOpenPlayers && id ? () => setProfile({ id, season: row.season_year || row.starts_on?.slice(0, 4) || row.ends_on?.slice(0, 4) }) : null;
      return <tr key={row.id} onClick={to ? event => {
        if (event.target.closest('button,a') || globalThis.getSelection()?.toString()) return;
        if (openProfile) openProfile();
        else navigate(to, { state: location.state });
      } : undefined}>
        <td><div className="lw-identity">
          <span className="lw-initials" data-tone={Number(id) % 4} aria-hidden="true">
            {String(row.name || '').trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase()}
          </span>
          <div>{openProfile ? <button type="button" className="lw-player" onClick={openProfile}
          aria-haspopup="dialog">{row.name}</button> : to ? <Link className="lw-player" to={to} state={location.state}>{row.name}</Link> : <b>{row.name}</b>}
          <small>{row.email}</small><small>{row.license_number}</small></div>
        </div></td>
        <td>{openProfile ? <Link className="lw-manage" to={to} state={location.state}
          aria-label={'Manage licences for ' + row.name}>{licenseLabel(row)}</Link> : licenseLabel(row)}{row.is_renewal&&<small>{row.renewed_from_year?`Renewed from ${row.renewed_from_year}`:'Full renewal'}</small>}</td>
        <td>{row.season_year||'Not recorded'}</td><td><Purchased row={row}/></td>
        <td>{licenseDate(licenseStartDate(row))}<small>to {licenseDate(row.ends_on)}</small></td>
        <td><Status value={row.status}/></td><td>{licenseSource(row.source)}</td>
      </tr>;
    })}</Table>{activeRegister?.error ? <p role="alert">{activeRegister.error} <button className="ap-secondary" onClick={()=>setRetry(n=>n+1)}>Retry register</button></p>
      : !result?.rows?.length&&<p role="status">{!activeRegister?'Loading register…':'No licences match these filters.'}</p>}
    <footer className="lw-actions">
      <span>{result?.total ? `${filters.page * filters.page_size + 1}–${Math.min((filters.page + 1) * filters.page_size, result.total)} of ${result.total}`
        : !activeRegister ? 'Loading register…' : activeRegister.error ? 'Register unavailable' : '0 licences'}</span>
      <Select label="Rows per page" value={String(filters.page_size)} onChange={size=>patch({page_size:Number(size)})}
        options={[10,25,50].map(size=>[String(size),String(size)])}/>
      <RegisterPageButtons page={filters.page} pageSize={filters.page_size} total={result?.total ?? (!activeRegister ? register?.result?.total : null) ?? 0}
        loading={!activeRegister} onPage={page=>setFilters(current=>current.page === page ? current : { ...current, page })}/>
    </footer>
    </div>
    <section className="lw-editor"><h2>Find any player</h2><p>Including players without a licence.</p><Field label="Player name, email or licence number"><input value={lookup} onChange={e=>setLookup(e.target.value)} placeholder="Type at least 2 characters…"/></Field>
      {activeLookup?.error&&<p role="alert">{activeLookup.error}</p>}
      {(activeLookup?.rows || []).map(player => {
        const id = licencePlayerId(player.id);
        return id && <Link className="lw-result" key={id} to={playerLocation(id)} state={location.state}>{player.name}<small>{player.email}</small></Link>;
      })}
    </section>
    {!!result?.reviews?.length&&<details><summary>Payments needing review ({result.reviews.length})</summary>{result.reviews.map((review,index) => {
      const id = licencePlayerId(review.player_id);
      return id && <Link className="lw-result" key={index} to={playerLocation(id)} state={location.state}>{review.name}<small>{review.reason}</small></Link>;
    })}</details>}
    </>}
    </>}
    {profile && showRegister && canOpenPlayers && <React.Suspense fallback={<p role="status">Opening player profile…</p>}>
      <QuickPlayerDrawer key={profile.id} playerId={profile.id} season={profile.season} initialTab="Licences"
        client={client} permissions={permissions} session={session} scopeId={scopeId} canManageLicences
        registerLocation={playerLocation(profile.id)} onClose={() => setProfile(null)} onSaved={() => setRetry(n => n + 1)}/>
    </React.Suspense>}
  </section>;
}

// Remove private rows and in-progress reviews synchronously on account/scope/grant
// changes rather than displaying the previous account until an effect runs.
export default function LicensesWorkspace(props){
  const [identity,setIdentity]=useState({client:props.client,version:0});
  if(identity.client!==props.client){setIdentity({client:props.client,version:identity.version+1});return null;}
  const platform = props.permissions?.role === 'super_admin';
  const standalone = !hasTenantMembership(props.permissions) && props.permissions?.allowed_tabs?.includes('licenses');
  if (!props.session?.user?.id || (props.scopeId && props.scopeId !== 'all') || !(platform || standalone)) {
    return <section className="lw-root"><h1>Licences</h1><p>Platform Licences access is required.</p></section>;
  }
  return <LicenseWorkspaceContent key={JSON.stringify([props.session.user.id,props.scopeId,props.permissions,identity.version])} {...props}/>;
}
