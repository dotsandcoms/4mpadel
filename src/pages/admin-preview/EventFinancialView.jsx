import { createElement, useRef, useState } from 'react';
import { Banknote, ChevronDown, Clock3, Coins, Columns3, Landmark, Percent, Search, Ticket } from 'lucide-react';
import SearchableDropdown from '../../components/SearchableDropdown.jsx';
import { useTableSort } from './useTableSort.jsx';
import { dateLabel } from './playersData.js';
import { eventStages, sapaStages, financialRow, financialTotals } from './settlementReview.js';
import EventSettlementAction, { EventStage } from './EventSettlementAction.jsx';
import './EventFinancialView.css';

const amounts = [
  ['entries', 'Entries'], ['paid', 'Paid'], ['billed', 'Billed'], ['collected', 'Collected'],
  ['commission', 'Est. 4M fee'], ['owing', 'Owing to organiser'], ['paidOut', 'Paid to organiser'], ['balance', 'Still owed'],
];
const cards = [
  ['collected', 'Total collected', Coins], ['entries', 'Entries', Ticket], ['billed', 'Total billed', Banknote],
  ['commission', 'Est. 4M fees', Percent], ['paidOut', 'Paid to organisers', Landmark], ['balance', 'Still owed', Clock3],
];
const rands = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', trailingZeroDisplay: 'stripIfInteger' });
const display = (key, value) => value == null ? '—' : ['entries', 'paid'].includes(key) ? value.toLocaleString('en-ZA') : rands.format(value);
const monthLabel = new Intl.DateTimeFormat('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const options = values => [...new Set(values.filter(Boolean))].sort();
const pageSize = 50;

function Filter({ label, value, onChange, items, all, format }) {
  return <label className="em-finance-filter">{label}
    <SearchableDropdown aria-label={label} value={value} onChange={e => onChange(e.target.value)}>
      <option value="">{all}</option>
      {items.map(item => <option value={item} key={item}>{format ? format(item) : item}</option>)}
    </SearchableDropdown></label>;
}

export default function EventFinancialView({ events, snapshots, checks, failed, client, session, go, refresh, progress }) {
  const [filters, setFilters] = useState({ query: '', stage: '', action: '', tier: '', month: '' });
  const [hidden, setHidden] = useState([]);
  const [page, setPage] = useState(1);
  const scroll = useRef(null);
  const changePage = value => { setPage(value); if (scroll.current) scroll.current.scrollTop = 0; };
  const update = key => value => { changePage(1); setFilters(current => ({ ...current, [key]: value })); };
  const visible = amounts.filter(([key]) => !hidden.includes(key));
  const table = useTableSort([
    ['Event / organiser', row => [row.event.event_name, row.organiser]], ['Date', 'date'],
    ['Event status', row => [row.stage, row.state?.days]], ['Next action', row => row.action.label],
    ...visible.map(([key, label]) => [label, key, { className: 'em-number' }]),
  ], { onChange: () => changePage(1) });
  const rows = events.map(event => {
    const row = financialRow(event, snapshots?.get(Number(event.id)), checks?.get(Number(event.id)));
    if (failed && (!row.state || row.entries == null)) row.action = { label: 'Unavailable' };
    return row;
  });
  const query = filters.query.trim().toLowerCase();
  const filtered = rows.filter(({ event, organiser, date, tier, state, stage, action }) =>
    (!query || [event.event_name, organiser, event.organiser_name, event.venue, event.city, event.clubs?.name, event.clubs?.short_name]
      .some(value => value?.toLowerCase().includes(query)))
    && (!filters.stage || stage === filters.stage || (filters.stage === 'Complete' && state?.stage === 'Complete')) && (!filters.action || action.label === filters.action)
    && (!filters.tier || tier === filters.tier) && (!filters.month || date.startsWith(filters.month)));
  const loading = events.length && (snapshots?.size !== events.length || (!checks && (filters.stage || filters.action)));
  const totals = loading ? null : financialTotals(filtered);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages);
  const ordered = table.orderBeforePaging(filtered);
  const figures = row => visible.map(([key]) => <td key={key} className="em-number" data-amount={key}>
    <span data-owed={key === 'balance' && row?.balance != null ? row.balance > 0 : undefined}>{display(key, row?.[key])}</span>
  </td>);
  return <>
    <div className="em-finance-cards">{cards.map(([key, label, Icon]) => <div key={key} className="ap-section">
      <span>{createElement(Icon, { size: 19, 'aria-hidden': true })}{label}</span><strong>{display(key, totals?.[key])}</strong>
    </div>)}</div>
    <section className="ap-section em-directory em-finance" aria-label="Event finances">
      <div className="ap-filter-bar">
        <label className="ap-filter-search"><Search size={16} /><span className="ap-visually-hidden">Search event finances</span>
          <input type="search" value={filters.query} placeholder="Search event, organiser or venue" onChange={e => update('query')(e.target.value)} /></label>
        <Filter label="Event status" all="All events" value={filters.stage} onChange={update('stage')} items={[...eventStages, ...sapaStages]} />
        <Filter label="Next action" all="All actions" value={filters.action} onChange={update('action')}
          items={options(rows.map(row => row.action.label).filter(label => label !== 'Checking…').concat(filters.action))} />
        <Filter label="Event tier" all="All tiers" value={filters.tier} onChange={update('tier')} items={options(rows.map(row => row.tier))} />
        <Filter label="Start date" all="All dates" value={filters.month} onChange={update('month')}
          items={options(rows.map(row => row.date.slice(0, 7))).reverse()} format={value => monthLabel.format(new Date(value + '-01'))} />
        <details className="em-columns" onKeyDown={e => {
          if (e.key === 'Escape') { e.currentTarget.open = false; e.currentTarget.querySelector('summary').focus(); }
        }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
          <summary><Columns3 size={16} /> Columns <ChevronDown size={15} /></summary>
          <div>{amounts.filter(([key]) => key !== 'balance').map(([key, label]) =>
            <label key={key}><input type="checkbox" checked={!hidden.includes(key)} onChange={() => {
              table.reset();
              setHidden(previous => previous.includes(key) ? previous.filter(item => item !== key) : [...previous, key]);
            }} />{label}</label>)}</div>
        </details>
      </div>
      {progress}
      <div className="pp-table-wrap" ref={scroll} tabIndex={0} role="region" aria-label="Financial overview">
        <table className="pp-table"><thead><tr>{table.headers}</tr></thead>
          <tbody>{ordered.slice((current - 1) * pageSize, current * pageSize).map(row =>
            <tr key={row.event.id}>
              <td><button className="ap-text-button" type="button" onClick={() => go('event', { event: row.event, tab: 'statement' })}>
                {row.event.event_name || 'Unnamed event'}</button><small>{row.organiser || 'Organiser not recorded'}</small></td>
              <td>{dateLabel(row.date)}<small>{row.tier === 'None' ? 'Untiered' : row.tier}</small></td>
              <td>{row.state ? <EventStage stage={row.stage} days={row.state.days} /> : '—'}</td>
              <td><EventSettlementAction {...{ row, go, client, session, refresh }} /></td>
              {figures(row)}
            </tr>)}</tbody>
          <tfoot><tr><td colSpan={4}>Total ({filtered.length} {filtered.length === 1 ? 'event' : 'events'})</td>{figures(totals)}</tr></tfoot>
        </table>
      </div>
      {!failed && !loading && !filtered.length && <p role="status">No events match these filters.</p>}
      <nav className="ap-pagination" aria-label="Financial overview pages">
        <span>Balances exclude amounts paid directly to organisers. The “All tiers” filter includes Bronze.</span>
        {pages > 1 && <div><button className="ap-secondary" disabled={current === 1} onClick={() => changePage(current - 1)}>Previous</button>
          <span>Page {current} of {pages}</span>
          <button className="ap-secondary" disabled={current === pages} onClick={() => changePage(current + 1)}>Next</button></div>}
      </nav>
    </section>
  </>;
}
