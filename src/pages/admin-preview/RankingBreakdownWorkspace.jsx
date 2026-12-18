import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { rankingPublicationLabels } from './sapaMainPublication.js';
import { rankingBreakdownColumns, rankingBreakdownCsvLimit, readRankingBreakdownCsv, requestRankingBreakdown } from './rankingBreakdownPublication.js';

const dateFormat = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const displayDate = value => dateFormat.format(new Date(value));
const pageSize = 25;

export default function RankingBreakdownWorkspace({ client, userId, scopeId, edition, onBack, onReloadEdition }) {
  const [current, setCurrent] = useState(undefined);
  const [reference, setReference] = useState('');
  const [csv, setCsv] = useState('');
  const [readingFile, setReadingFile] = useState(false);
  const [inputError, setInputError] = useState('');
  const [error, setError] = useState(null);
  const [action, setAction] = useState(null);
  const [review, setReview] = useState(null);
  const [published, setPublished] = useState(null);
  const [needsStatus, setNeedsStatus] = useState(true);
  const operation = useRef(null);
  const title = useRef(null);
  const csvInput = useRef(null);
  const fileRequest = useRef(null);
  const headingId = useId();
  const instructionsId = useId();
  const errorId = useId();

  const run = useCallback(async (action, payload, proposal, expectedRevision) => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    const isCurrent = () => operation.current === controller && !controller.signal.aborted;
    setAction(action);
    setError(null);
    let timeout;
    try {
      const receipt = await Promise.race([
        requestRankingBreakdown(client, { userId, scopeId, isCurrent, signal: controller.signal }, action, edition, payload, proposal),
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            reject(new Error('The ranking breakdown request timed out.'));
            controller.abort();
          }, 25_000);
        }),
      ]);
      if (!isCurrent()) return;
      if (action === 'status') {
        setCurrent(receipt);
        setNeedsStatus(false);
      } else if (action === 'review') {
        if (receipt.revision !== expectedRevision) {
          throw Object.assign(new Error('The published breakdown changed. Reload its status before reviewing again.'), { code: '40001' });
        }
        setReview({ payload, proposal: receipt });
      } else {
        setPublished(receipt);
        setCurrent(receipt);
        setReference('');
        setCsv('');
        setReview(null);
        requestAnimationFrame(() => title.current?.focus());
      }
    } catch (issue) {
      if (operation.current !== controller) return;
      setError({ code: issue.code, message: issue.message || 'The ranking breakdown could not be confirmed.' });
      if (action !== 'review' || issue.code === '40001' || issue.code === 'unsupported') {
        setNeedsStatus(true);
        setReview(null);
      }
    } finally {
      clearTimeout(timeout);
      if (operation.current === controller) {
        operation.current = null;
        setAction(null);
      }
    }
  }, [client, edition, scopeId, userId]);

  useEffect(() => {
    title.current?.focus();
    void run('status');
    return () => {
      operation.current?.abort();
      operation.current = null;
      fileRequest.current = null;
    };
  }, [run]);

  const updateCsv = value => { setCsv(value); setInputError(''); setError(null); };
  const importFile = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > rankingBreakdownCsvLimit) { setInputError('Choose a CSV up to 5 MB.'); return; }
    const request = {};
    fileRequest.current = request;
    setReadingFile(true);
    try {
      const text = await file.text();
      if (request === fileRequest.current) updateCsv(text);
    } catch {
      if (request === fileRequest.current) setInputError('The CSV could not be read. Select it again or paste the results.');
    } finally {
      if (request === fileRequest.current) setReadingFile(false);
    }
  };

  const reviewResults = event => {
    event.preventDefault();
    if (operation.current || needsStatus || readingFile) return;
    try {
      const rows = readRankingBreakdownCsv(csv);
      const source = reference.trim();
      if (!source) {
        setError({ message: 'Enter the official source reference.' });
        event.currentTarget.elements.breakdownReference.focus();
        return;
      }
      void run('review', { p_reference: source, p_rows: rows }, null, (current?.revision ?? 0) + 1);
    } catch (issue) {
      setInputError(issue.message);
      csvInput.current?.focus();
    }
  };
  const busy = Boolean(action) || readingFile;
  const editionLabel = rankingPublicationLabels[edition.category];

  return <section className="ap-section ap-sapa-panel ap-sapa-breakdown" aria-labelledby={headingId}>
    <div className="ap-sapa-heading">
      <h2 id={headingId} ref={title} tabIndex={-1}>Points breakdown</h2>
      <button type="button" className="ap-secondary" disabled={busy} onClick={onBack}>Back to ranking editions</button>
    </div>
    <p><strong>{editionLabel} · <time dateTime={edition.edition}>{displayDate(edition.edition)}</time></strong></p>
    {current ? <>
      <p className="ap-sapa-reference">Last publication · {current.rowCount.toLocaleString()} results for {current.playerCount.toLocaleString()} players · {current.reference}</p>
      <p>4M hides a player’s breakdown while linked competition evidence needs review.</p>
    </> : current === null && <p className="ap-sapa-reference">This edition has no published points breakdown.</p>}
    <div className="ap-sapa-notice" role="status">{action === 'status' ? 'Loading breakdown status…'
      : action === 'review' ? 'Checking results against the ranking edition…' : action === 'publish' ? 'Publishing the reviewed points breakdown…'
        : published ? 'Points breakdown published.' : ''}</div>
    {error && <p className="ap-sapa-error" role="alert">{error.message}</p>}

    {needsStatus && !action && error && error.code !== 'unsupported' && <div className="ap-sapa-actions">
      <button type="button" className="ap-secondary" onClick={() => run('status')}>Reload breakdown status</button>
      {error.code === '40001' && <button type="button" className="ap-secondary" onClick={onReloadEdition}>Reload current editions</button>}
    </div>}

    {review && <BreakdownReview proposal={review.proposal} busy={busy}
      onCancel={() => { setReview(null); requestAnimationFrame(() => title.current?.focus()); }}
      onPublish={() => run('publish', { ...review.payload, p_review_key: review.proposal.reviewKey }, review.proposal)} />}

    {!needsStatus && !review && <form onSubmit={reviewResults}>
      <fieldset className="of-fields ap-sapa-fields" disabled={busy}>
        <label className="ap-sapa-wide">Official breakdown reference<input type="text" required autoComplete="off" maxLength={200}
          name="breakdownReference" value={reference} onChange={event => { setReference(event.target.value); setError(null); setPublished(null); }} /></label>
        <div className="ap-sapa-wide ap-sapa-csv">
          <p id={instructionsId}>Use <code>{rankingBreakdownColumns}</code>. Include the complete results for each player you want to update. Enter one result per event and division for that player.
            Use <code>true</code> for points included in the ranking and <code>false</code> for other results.
            {['men', 'women'].includes(edition.category) && ' SAPA Main allows up to eight counted results per player.'}</p>
          <label>Upload breakdown CSV<input type="file" accept=".csv,text/csv" aria-describedby={instructionsId} onChange={importFile} /></label>
          <label>Breakdown CSV<textarea ref={csvInput} rows={6} spellCheck={false} autoComplete="off" value={csv}
            aria-invalid={Boolean(inputError)} aria-describedby={`${instructionsId}${inputError ? ' ' + errorId : ''}`}
            onChange={event => { updateCsv(event.target.value); setPublished(null); }} /></label>
          {inputError && <p id={errorId} className="ap-sapa-error" role="alert">{inputError}</p>}
        </div>
      </fieldset>
      <div className="ap-sapa-actions"><button type="submit" className="ap-primary" disabled={busy}>Review points breakdown</button></div>
    </form>}
  </section>;
}

function BreakdownReview({ proposal, busy, onCancel, onPublish }) {
  const table = useTableSort([
    ['Player', 'playerName'], ['Event and division', row => [row.eventName, row.divisionName]],
    ['Position', 'position'], ['Result points', 'points'], ['Counted', 'counted'], ['Ranking points', 'rankingPoints'],
  ], { onChange: () => setPage(0) });
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const title = useRef(null);
  const titleId = useId();
  useEffect(() => { title.current?.focus(); }, []);
  const search = query.trim().toLowerCase();
  const rows = search ? proposal.rows.filter(row => [row.playerName, row.playerId, row.eventName, row.divisionName]
    .some(value => value.toLowerCase().includes(search))) : proposal.rows;
  const start = page * pageSize;
  const visible = table.order(rows).slice(start, start + pageSize);
  return <div className="ap-sapa-breakdown-review" aria-labelledby={titleId}>
    <h3 id={titleId} tabIndex={-1} ref={title}>Review points breakdown</h3>
    <p><strong>{proposal.rowCount.toLocaleString()} results · {proposal.playerCount.toLocaleString()} players</strong></p>
    <p className="ap-sapa-reference">{proposal.reference}</p>
    <p>Each player’s counted points match the published standings for this edition.</p>
    {proposal.retainedPlayerCount > 0 && <p>{proposal.retainedPlayerCount === 1
      ? 'One other player keeps their saved breakdown.'
      : `${proposal.retainedPlayerCount.toLocaleString()} other players keep their saved breakdowns.`}</p>}
    <label className="ap-sapa-search">Find a player or event<input type="search" value={query} disabled={busy}
      onChange={event => { setQuery(event.target.value); setPage(0); }} /></label>
    <div className="of-table ap-sapa-breakdown-table" tabIndex={0} role="region" aria-label="Reviewed ranking results"><RecordTable sort={table} caption={<caption className="ap-visually-hidden">Results included in the reviewed points breakdown</caption>}>{visible.map(row => <tr key={`${row.playerId}:${row.eventId}:${row.divisionId}`}>
        <th scope="row">{row.playerName}<small>4M ID {row.playerId}</small></th>
        <td>{row.eventName}<small>{row.divisionName} · <time dateTime={row.eventDate}>{displayDate(row.eventDate)}</time>
          {row.source === 'archive' && ' · Archived result'}</small></td>
        <td>{row.position}</td><td>{row.points}</td><td>{row.counted ? 'Yes' : 'No'}</td><td>{row.rankingPoints}</td>
      </tr>)}</RecordTable></div>
    {visible.length === 0 && <p>No results match this search.</p>}
    <div className="ap-sapa-pagination">
      <span role="status">{rows.length ? `${start + 1}–${start + visible.length} of ${rows.length.toLocaleString()} results` : '0 results'}</span>
      <button type="button" className="ap-secondary" disabled={busy || !page} onClick={() => setPage(page - 1)}>Previous</button>
      <button type="button" className="ap-secondary" disabled={busy || start + pageSize >= rows.length} onClick={() => setPage(page + 1)}>Next</button>
    </div>
    <div className="ap-sapa-actions">
      <button type="button" className="ap-secondary" disabled={busy} onClick={onCancel}>Cancel review</button>
      <button type="button" className="ap-primary" disabled={busy} onClick={onPublish}>Publish points breakdown</button>
    </div>
  </div>;
}
