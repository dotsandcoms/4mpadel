import { useTableSort } from './useTableSort.jsx';
import { Fragment, useEffect, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, History, RefreshCw } from 'lucide-react';
import { Dialog } from './PlayersWorkspace.jsx';
import RecordLoading from './RecordLoading.jsx';
import { formatAuditDate } from './reviewAuditData.js';
import { loadOrganisationActivity, loadOrganisationActivityDetails } from './organisationActivityData.js';

const title = 'Organisation activity log';
const humanLabel = value => String(value || '').replaceAll('.', ' ').replaceAll('_', ' ').replace(/^org /, 'Organisation ').replace(/^./, first => first.toUpperCase());
const detailValue = value => {
  if (value == null || value === '') return 'Not recorded';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
};

function ActivityDetails({ client, userId, scopeId, id }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    loadOrganisationActivityDetails(client, { userId, scopeId, signal: controller.signal }, id)
      .then(details => { if (!controller.signal.aborted) setResult({ details }); })
      .catch(error => { if (!controller.signal.aborted) setResult({ error: error.message }); });
    return () => controller.abort();
  }, [client, userId, scopeId, id]);

  if (result?.error) return <p role="alert">{result.error}</p>;
  if (!result) return <RecordLoading label="Loading activity details…" />;
  const { changes = {}, ...details } = result.details || {};
  const changedFields = Object.entries(changes || {});
  const metadata = Object.entries(details);
  if (!changedFields.length && !metadata.length) return <p>No additional details were recorded.</p>;
  return <>
    {metadata.length > 0 && <dl>{metadata.map(([field, value]) => <div key={field}>
      <dt>{humanLabel(field)}</dt><dd>{detailValue(value)}</dd>
    </div>)}</dl>}
    {changedFields.length > 0 && <dl>{changedFields.map(([field, change]) => <div key={field}>
      <dt>{humanLabel(field)}</dt><dd className="of-review-pair">
        <div><small>Before</small>{detailValue(change?.from)}</div>
        <div><small>After</small>{detailValue(change?.to)}</div>
      </dd>
    </div>)}</dl>}
  </>;
}

export default function OrganisationActivityLog({ client, session, scopeId, onClose }) {
  const { headers, serverOrder } = useTableSort([
    ['Activity', 'action'], ['Changed by', 'actor_email'], ['Date and time', 'created_at'], ['Details'],
  ], { server: true, onChange: () => changePage(1) });
  const userId = session?.user?.id;
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(1);
  const [revision, reload] = useState(0);
  const [result, setResult] = useState(null);
  const [expanded, setExpanded] = useState(null);
  const requestKey = JSON.stringify([category, page, revision, serverOrder]);

  useEffect(() => {
    const controller = new AbortController();
    loadOrganisationActivity(client, { userId, scopeId, signal: controller.signal }, category, page, serverOrder)
      .then(log => { if (!controller.signal.aborted) setResult({ ...log, requestKey }); })
      .catch(error => { if (!controller.signal.aborted) setResult({ error: error.message, requestKey }); });
    return () => controller.abort();
  }, [client, userId, scopeId, category, page, requestKey, serverOrder]);

  const current = result?.requestKey === requestKey ? result : null;
  const changePage = next => { setExpanded(null); setPage(next); };
  const refresh = () => { setExpanded(null); reload(value => value + 1); };

  return <Dialog title={title} kicker="Organisations" className="of-dialog of-audit-dialog" onClose={onClose}>
    <div className="of-audit-controls">
      <label>Record type <select value={category} onChange={event => { setCategory(event.target.value); changePage(1); }}>
        <option value="">All activity</option><option value="organisation">Organisations</option>
        <option value="member">Members</option><option value="event">Events and divisions</option>
      </select></label>
      <button className="ap-secondary" type="button" disabled={!current} onClick={refresh}>
        <RefreshCw size={16} aria-hidden="true" /> Refresh activity
      </button>
    </div>
    <div className="of-audit-body" key={requestKey}>
      {!current ? <RecordLoading label="Loading organisation activity…" detail={serverOrder ? undefined : "The most recent changes appear first."} />
        : current.error ? <div className="of-audit-message" role="alert">
          <strong>Couldn’t load activity</strong><p>{current.error}</p>
          <button type="button" className="ap-secondary" onClick={refresh}>Try again</button>
        </div>
        : !current.rows.length ? <div className="of-audit-message" role="status">
          <History size={24} aria-hidden="true" /><strong>No activity on this page</strong>
          {category && <p>Choose another record type to see more activity.</p>}
        </div> :
        <table aria-label="Organisation activity">
          <thead><tr>{headers}</tr></thead>
          <tbody>{current.rows.map(row => {
            const open = expanded === row.id;
            const subject = [row.event_name, row.division_name].filter(Boolean).join(' · ') || row.name || row.entity_id || row.organisation_id;
            return <Fragment key={row.id}>
              <tr className="of-audit-entry">
                <td id={`organisation-audit-action-${row.id}`}><strong>{humanLabel(row.action)}</strong>
                  {subject && <small>{subject}</small>}</td>
                <td>{row.actor_email || 'System'}</td>
                <td><time dateTime={row.created_at}>{formatAuditDate(row.created_at, true)}</time></td>
                <td><button type="button" aria-expanded={open} aria-describedby={`organisation-audit-action-${row.id}`}
                  aria-controls={`organisation-audit-${row.id}`} onClick={() => setExpanded(open ? null : row.id)}>
                  {open ? 'Hide details' : 'View details'} <ChevronDown size={16} aria-hidden="true" />
                </button></td>
              </tr>
              <tr id={`organisation-audit-${row.id}`} hidden={!open}><td colSpan={4}>
                {open && <ActivityDetails {...{ client, userId, scopeId }} id={row.id} />}
              </td></tr>
            </Fragment>;
          })}</tbody>
        </table>}
    </div>
    {(page > 1 || current?.hasMore) && <nav className="of-audit-controls" aria-label="Organisation activity pages">
      <button className="ap-secondary" type="button" disabled={page === 1 || !current} onClick={() => changePage(page - 1)}>
        <ChevronLeft size={16} aria-hidden="true" /> Newer
      </button>
      <span role="status">Page {page}</span>
      <button className="ap-secondary" type="button" disabled={!current?.hasMore} onClick={() => changePage(page + 1)}>
        Older <ChevronRight size={16} aria-hidden="true" />
      </button>
    </nav>}
  </Dialog>;
}
