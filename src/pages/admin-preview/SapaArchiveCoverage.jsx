import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { rankingPublicationLabels } from './sapaMainPublication.js';

const pageSize = 25;
const statuses = {
  verified: 'Verified', queued: 'Queued', running: 'Capturing', retry: 'Retry scheduled',
  not_queued: 'Awaiting capture', needs_evidence: 'Needs evidence', blocked: 'Capture blocked',
  shared_link: 'Shared player link', hidden_profile: 'Profile hidden', unverified_identity: 'Unverified player identity',
};
const dateDisplay = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

async function readCoverage(client, userId, category, query, signal) {
  const auth = await client.auth.getUser();
  signal.throwIfAborted();
  if (auth.error || auth.data?.user?.id !== userId) throw new Error('Your account changed. Reopen Ranking editions.');
  const request = client.rpc('review_admin_sapa_ranking_archive_coverage', {
    p_category: category, p_search: query.search || null, p_page: query.page,
    p_expected_verified_at: query.verifiedAt,
  });
  const { data, error } = await (request.abortSignal ? request.abortSignal(signal) : request);
  signal.throwIfAborted();
  if (error?.code === '40001') throw new Error('The imported edition changed. Reload archive coverage to continue.');
  if (error?.code === '42501') throw new Error('Current platform administrator access is required.');
  if (['PGRST202', '42883'].includes(error?.code)) throw new Error('Archive coverage is unavailable on this connection.');
  if (error) throw new Error('Archive coverage could not load. Try again.');
  if (data === null && query.verifiedAt === null) return null;
  if (data?.category !== category || data.page !== query.page || !/^\d{4}-\d{2}-\d{2}$/.test(data.edition)
    || !Number.isFinite(Date.parse(data.edition)) || !Number.isFinite(Date.parse(data.verifiedAt))
    || query.verifiedAt !== null && query.verifiedAt !== data.verifiedAt
    || !Number.isInteger(data.sourceCount) || data.sourceCount < 1 || data.sourceCount > 10000
    || !Number.isInteger(data.total) || data.total < 0 || data.total > data.sourceCount
    || !Array.isArray(data.rows) || data.rows.length !== Math.max(0, Math.min(pageSize, data.total - (data.page - 1) * pageSize))
    || data.rows.some(row => !row || !/^R[0-9]+$/.test(row.providerId) || typeof row.name !== 'string' || !row.name.trim()
      || !Number.isInteger(row.rank) || row.rank < 1 || !Object.hasOwn(statuses, row.status)
      || (row.status === 'verified' ? !Number.isInteger(row.resultCount) || row.resultCount < 0 : row.resultCount !== null))
    || new Set(data.rows.map(row => row.providerId)).size !== data.rows.length) {
    throw new Error('The server returned an unverified archive coverage report.');
  }
  return data;
}

export default function SapaArchiveCoverage({ client, userId, category, onBack }) {
  const table = useTableSort([
    ['Rank', 'rank'], ['Player', 'name'], ['Results', 'resultCount'], ['Archive status', row => statuses[row.status]],
  ], { pageOnly: true });
  const title = useRef(null);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState({ search: '', page: 1, verifiedAt: null });
  const [response, setResponse] = useState(null);
  const current = response?.query === query ? response : null;
  const data = current?.data;
  const first = (query.page - 1) * pageSize + 1;

  useEffect(() => { title.current?.focus(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setResponse({ query, error: 'Archive coverage timed out. Reload to try again.' });
    }, 20000);
    readCoverage(client, userId, category, query, controller.signal).then(data => {
      if (!controller.signal.aborted) setResponse({ query, data });
    }).catch(error => {
      if (!controller.signal.aborted) setResponse({ query, error: error.message });
    }).finally(() => clearTimeout(timeout));
    return () => { controller.abort(); clearTimeout(timeout); };
  }, [client, userId, category, query]);

  return <section className="ap-section ap-sapa-panel" aria-labelledby="sapa-archive-coverage">
    <button type="button" className="ap-back-button" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /> Back to ranking editions</button>
    <div className="ap-sapa-heading">
      <h2 ref={title} id="sapa-archive-coverage" tabIndex={-1}>Archive coverage · {rankingPublicationLabels[category]}</h2>
      <button type="button" className="ap-secondary" disabled={!current}
        onClick={() => setQuery({ search: query.search, page: 1, verifiedAt: null })}>Reload archive coverage</button>
    </div>
    {data && <p><time dateTime={data.edition}>{dateDisplay.format(new Date(data.edition))}</time> · {data.sourceCount.toLocaleString('en-ZA')} players in the imported edition</p>}
    <form className="ap-sapa-award-filter" onSubmit={event => {
      event.preventDefault();
      setQuery({ search: search.trim(), page: 1, verifiedAt: data?.verifiedAt ?? null });
    }}>
      <div className="cw-actions">
        <label className="ap-sapa-search">Find a player<input type="search" placeholder="Name or RankedIn ID" value={search}
          maxLength={160} onChange={event => setSearch(event.target.value)} /></label>
        <button type="submit" className="ap-secondary" disabled={!current || Boolean(current.error)}>Search</button>
      </div>
    </form>
    {!current && <p role="status">Checking saved points breakdowns…</p>}
    {current?.error && <p role="alert" className="ap-sapa-error">{current.error}</p>}
    {data === null && <p>No imported edition is available for this category.</p>}
    {data?.total === 0 && <p>No players match this search.</p>}
    {data?.rows.length > 0 && <div className="of-table ap-sapa-table"><RecordTable sort={table} caption={<caption className="ap-visually-hidden">Saved player points breakdowns</caption>}>{table.order(data.rows).map(row => <tr key={row.providerId}>
        <td>{row.rank}</td><th scope="row">{row.name}<small>{row.providerId}</small></th>
        <td>{row.resultCount ?? '—'}</td><td>{statuses[row.status]}</td>
      </tr>)}</RecordTable></div>}
    {data?.total > 0 && <nav className="ap-sapa-pagination" aria-label="Archive coverage pages">
      <span role="status">{first}–{first + data.rows.length - 1} of {data.total.toLocaleString('en-ZA')} {data.total === 1 ? 'player' : 'players'}</span>
      <button type="button" className="ap-secondary" disabled={data.page <= 1}
        onClick={() => setQuery({ ...query, page: data.page - 1, verifiedAt: data.verifiedAt })}>Previous</button>
      <button type="button" className="ap-secondary" disabled={data.page * pageSize >= data.total}
        onClick={() => setQuery({ ...query, page: data.page + 1, verifiedAt: data.verifiedAt })}>Next</button>
    </nav>}
  </section>;
}
