import { useEffect, useId, useMemo, useRef, useState } from 'react';
import ArchivedAwardIdentityWorkspace from './ArchivedAwardIdentityWorkspace.jsx';
import { awardDivisionPageSize, awardSourceKey, isArchivedAwardSource, isEditionDay, requestNativeAwardsEdition, sapaCountedLimit } from './nativeAwardsEdition.js';
import { rankingPublicationLabels } from './sapaMainPublication.js';
import SapaEditionStandings from './SapaEditionStandings.jsx';

const dateFormat = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const displayDate = value => dateFormat.format(new Date(value));
const blankFilters = { query: '', from: '', through: '' };

export default function NativeAwardsEditionWorkspace({ client, userId, scopeId, category, current, onBack, onReload, onPublished }) {
  const title = useId();
  const sourceRadioName = useId();
  const heading = useRef(null);
  const action = useRef(null);
  const [edition, setEdition] = useState('');
  const [reference, setReference] = useState('');
  const [filters, setFilters] = useState(blankFilters);
  const [applied, setApplied] = useState(blankFilters);
  const [source, setSource] = useState('native');
  const [archiveApproved, setArchiveApproved] = useState(false);
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [inventory, setInventory] = useState(null);
  const [selected, setSelected] = useState(new Map());
  const [identitySource, setIdentitySource] = useState(null);
  const [review, setReview] = useState(null);
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState(null);
  const [filterError, setFilterError] = useState('');
  const [busy, setBusy] = useState(null);
  const [requireReload, setRequireReload] = useState(false);
  const [complete, setComplete] = useState(false);

  const query = useMemo(() => isEditionDay(edition) ? {
    p_category: category, p_edition: edition, p_query: applied.query || null,
    p_from: applied.from || '0001-01-01', p_through: applied.through || edition,
    p_limit: awardDivisionPageSize, p_offset: offset,
  } : null, [applied, category, edition, offset]);
  const catalog = inventory?.query === query && inventory?.reload === reload && inventory?.source === source ? inventory : null;
  const loading = Boolean(query && !catalog);
  const selectedRows = [...selected.values()];
  const archives = selectedRows.filter(isArchivedAwardSource);
  const canReview = Boolean(query && selectedRows.some(row => row.awardCount > 0) && reference.trim() && (!archives.length || archiveApproved));

  useEffect(() => {
    heading.current?.focus();
    return () => {
      action.current?.abort();
      action.current = null;
    };
  }, []);

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    requestNativeAwardsEdition(client, { userId, scopeId, isCurrent, signal: controller.signal }, source === 'archive' ? 'listArchive' : 'list', query)
      .then(page => { if (isCurrent()) setInventory({ query, reload, source, page }); })
      .catch(issue => { if (isCurrent()) setInventory({ query, reload, source, error: issue.message || 'Could not load award divisions.' }); });
    return () => controller.abort();
  }, [client, query, reload, scopeId, source, userId]);

  const changeEdition = value => {
    setEdition(value);
    setFilters(blankFilters);
    setApplied(blankFilters);
    setOffset(0);
    setSelected(new Map());
    setArchiveApproved(false);
    setFilterError('');
    setError(null);
  };
  const updateSelected = (row, checked) => {
    setArchiveApproved(false);
    setSelected(previous => {
      const next = new Map(previous);
      const key = awardSourceKey(row);
      if (checked) next.set(key, row);
      else next.delete(key);
      return next;
    });
  };
  const filter = event => {
    event.preventDefault();
    if (filters.from && filters.through && filters.from > filters.through || filters.from > edition || filters.through > edition) {
      setFilterError('Choose a date range that ends on or before the edition date.');
      return;
    }
    setFilterError('');
    setApplied({ ...filters, query: filters.query.trim() });
    setOffset(0);
  };

  const reloadIdentitySource = () => {
    updateSelected(identitySource, false);
    setReload(value => value + 1);
  };

  const run = async operation => {
    if (action.current || requireReload) return;
    const publishing = operation === 'confirm';
    if (publishing ? !review || !complete : !canReview) return;
    const controller = new AbortController();
    action.current = controller;
    const isCurrent = () => action.current === controller && !controller.signal.aborted;
    const scope = { p_category: category, p_edition: edition };
    const requestAction = publishing ? 'confirm' : archives.length ? 'reviewMixed' : 'review';
    const payload = publishing ? { ...scope, p_review_token: review.reviewToken, p_confirm_complete: true } : {
      ...scope, p_division_ids: selectedRows.filter(row => !isArchivedAwardSource(row)).map(row => row.divisionId),
      p_reference: reference.trim(), p_counted_limit: sapaCountedLimit(edition),
      ...(archives.length ? { p_archive_sources: archives.map(({ eventId, divisionId }) => ({ eventId, divisionId })), p_confirm_archive_category: true } : {}),
    };
    setBusy(operation);
    setError(null);
    let timer;
    try {
      const data = await Promise.race([
        requestNativeAwardsEdition(client, { userId, scopeId, isCurrent, signal: controller.signal }, requestAction, payload,
          { current, selected, proposal: review }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('The award edition request timed out.'));
            controller.abort();
          }, 45_000);
        }),
      ]);
      if (!isCurrent()) return;
      if (publishing) {
        onPublished(data);
        setNotice(data);
      } else {
        setReview(data);
        setComplete(false);
      }
      requestAnimationFrame(() => heading.current?.focus());
    } catch (issue) {
      if (action.current !== controller) return;
      setError(issue.message || 'The award edition could not be confirmed.');
      if (publishing || issue.code === '40001' || issue.code === 'unsupported' || /account changed/i.test(issue.message || '')) {
        setReview(null);
        setComplete(false);
        setRequireReload(true);
      }
    } finally {
      clearTimeout(timer);
      if (action.current === controller) {
        action.current = null;
        setBusy(null);
      }
    }
  };

  if (identitySource) return <ArchivedAwardIdentityWorkspace key={awardSourceKey(identitySource)}
    client={client} userId={userId} scopeId={scopeId} category={category} edition={edition} source={identitySource} onChanged={reloadIdentitySource}
    onBack={() => { setIdentitySource(null); requestAnimationFrame(() => heading.current?.focus()); }} />;

  return <section className="ap-section ap-sapa-panel ap-sapa-award-edition" aria-labelledby={title}>
    <div className="ap-sapa-heading">
      <h2 id={title} ref={heading} tabIndex={-1}>{notice ? 'Award edition published' : review ? 'Review award edition' : 'Build from 4M awards'}</h2>
      <button type="button" className="ap-secondary" disabled={Boolean(busy)} onClick={requireReload ? onReload : onBack}>Back to ranking editions</button>
    </div>
    <p><strong>{rankingPublicationLabels[category]}</strong></p>
    <div role="status" className="ap-sapa-notice">{busy === 'review' ? 'Calculating the reviewed edition…' : busy === 'confirm' ? 'Publishing standings and points breakdowns…' : ''}</div>
    {error && <p role="alert" className="ap-sapa-error">{error}</p>}
    {requireReload && <div className="ap-sapa-actions"><button type="button" className="ap-secondary" onClick={onReload}>Reload current editions</button></div>}

    {notice && <>
      <p role="status">{displayDate(notice.edition)} published with {notice.standingCount.toLocaleString()} players and {notice.resultCount.toLocaleString()} results from {notice.divisionCount.toLocaleString()} divisions.</p>
      {notice.version === 2 && <p>Included {notice.archivedDivisionCount.toLocaleString()} archived divisions. <ReconciliationCount value={notice.unmatchedAwardCount} /></p>}
    </>}

    {!requireReload && !notice && !review && <>
      <p>SAPA Main counts each player’s best {query ? sapaCountedLimit(edition) : '8 (10 from 2027)'} tournament results over the previous 12 months.</p>
      <fieldset className="of-fields ap-sapa-fields" disabled={Boolean(busy)}>
        <label>Edition date<input name="awardEditionDate" type="date" value={edition} min={current?.edition} onChange={event => changeEdition(event.target.value)} /></label>
        <label>Approval reference<input type="text" name="awardEditionReference" autoComplete="off" maxLength={200} value={reference}
          onChange={event => { setReference(event.target.value); setError(null); }} /></label>
      </fieldset>
      {!query && <p>Choose the edition date to see eligible divisions.</p>}
      {query && <>
        <fieldset className="ap-sapa-award-source" disabled={Boolean(busy)}>
          <legend>Award source</legend>
          <label><input name={sourceRadioName} type="radio" checked={source === 'native'} onChange={() => { setSource('native'); setOffset(0); }} />4M awards</label>
          <label><input name={sourceRadioName} type="radio" checked={source === 'archive'} onChange={() => { setSource('archive'); setOffset(0); }} />Historical archive</label>
        </fieldset>
        {source === 'archive' && <p>Archived results use verified 4M identity matches. Unmatched award slots remain pending staff reconciliation.</p>}
        <form className="ap-sapa-award-filter" onSubmit={filter}>
          <fieldset className="of-fields ap-sapa-fields" disabled={Boolean(busy)}>
            <label>Find an event or division<input type="search" name="awardQuery" maxLength={100} value={filters.query}
              onChange={event => setFilters({ ...filters, query: event.target.value })} /></label>
            <label>From<input type="date" name="awardFrom" max={edition} value={filters.from} onChange={event => setFilters({ ...filters, from: event.target.value })} /></label>
            <label>Through<input type="date" name="awardThrough" max={edition} value={filters.through} onChange={event => setFilters({ ...filters, through: event.target.value })} /></label>
          </fieldset>
          {filterError && <p className="ap-sapa-error" role="alert">{filterError}</p>}
          <button type="submit" className="ap-secondary" disabled={Boolean(busy)}>Filter divisions</button>
        </form>
        {loading && <p role="status">Loading eligible award divisions…</p>}
        {catalog?.error && <><p role="alert" className="ap-sapa-error">{catalog.error}</p>
          <button type="button" className="ap-secondary" onClick={() => setReload(value => value + 1)}>Reload award divisions</button></>}
        {catalog?.page && <>
          {catalog.page.divisions.length ? <AwardDivisionPicker rows={catalog.page.divisions} selected={selected} disabled={Boolean(busy)}
            onToggle={updateSelected} onInspect={setIdentitySource} />
            : <p>No eligible award divisions match this date and filter.</p>}
          <div className="ap-sapa-pagination">
            <span role="status">{catalog.page.divisions.length ? `Divisions ${offset + 1}–${offset + catalog.page.divisions.length}` : '0 divisions'}</span>
            <button type="button" className="ap-secondary" disabled={!offset || Boolean(busy)} onClick={() => setOffset(offset - awardDivisionPageSize)}>Previous divisions</button>
            <button type="button" className="ap-secondary" disabled={!catalog.page.hasMore || Boolean(busy)} onClick={() => setOffset(catalog.page.nextOffset)}>Next divisions</button>
          </div>
        </>}
        {selectedRows.length > 0 && <SourceList rows={selectedRows} label={`Selected divisions · ${selectedRows.length}`} disabled={Boolean(busy)} onRemove={row => updateSelected(row, false)} />}
      </>}
      {archives.length > 0 && <div className="ap-sapa-confirm-edition">
        <p>{archives.length.toLocaleString()} archived divisions selected. <ReconciliationCount value={archives.reduce((total, row) => total + row.unmatchedAwardCount, 0)} /></p>
        <label><input type="checkbox" checked={archiveApproved} disabled={Boolean(busy)} onChange={event => setArchiveApproved(event.target.checked)} />
          I confirm these archived divisions belong in {rankingPublicationLabels[category]} and the identified results are approved for this edition.</label>
      </div>}
      {selected.size > 0 && selectedRows.every(row => row.awardCount === 0) && <p>Select a division with public player awards to review an edition.</p>}
      <div className="ap-sapa-actions"><button type="button" className="ap-primary" disabled={Boolean(busy) || !canReview}
        onClick={() => run('review')}>Review award edition</button></div>
    </>}

    {!notice && review && <>
      <p><strong><time dateTime={review.edition}>{displayDate(review.edition)}</time> · {review.standingCount.toLocaleString()} players · {review.resultCount.toLocaleString()} results</strong></p>
      <p className="ap-sapa-reference">Approval · {review.reference} · Best {review.countedLimit} results per player</p>
      <BaselineSummary review={review} />
      <SourceList rows={review.divisions} label={`Reviewed source divisions · ${review.divisions.length}`} open />
      {review.version === 2 && <p>{review.divisionIds.length.toLocaleString()} 4M divisions · {review.archivedDivisionCount.toLocaleString()} archived divisions. <ReconciliationCount value={review.unmatchedAwardCount} /></p>}
      {review.tieBreaks.length > 0 && <CutoffReview review={review} />}
      <p>Equal points earn the same rank.</p>
      <SapaEditionStandings rows={review.standings} busy={Boolean(busy)} unknownMovement={review.baseline.source !== 'fourm'} />
      <div className="ap-sapa-confirm-edition">
        <p>Use this edition for {rankingPublicationLabels[category]} tournament seeding. Review the public release from Ranking editions.</p>
        <label><input type="checkbox" checked={complete} disabled={Boolean(busy)} onChange={event => setComplete(event.target.checked)} />
          I confirm this is the complete approved source set for this edition.</label>
      </div>
      <div className="ap-sapa-actions">
        <button type="button" className="ap-secondary" disabled={Boolean(busy)} onClick={() => { setReview(null); setComplete(false); requestAnimationFrame(() => heading.current?.focus()); }}>Back to source selection</button>
        <button type="button" className="ap-primary" disabled={Boolean(busy) || !complete} onClick={() => run('confirm')}>Publish award edition</button>
      </div>
    </>}
  </section>;
}

function AwardDivisionPicker({ rows, selected, disabled, onToggle, onInspect }) {
  const events = new Map();
  for (const row of rows) {
    const event = events.get(row.eventId) ?? { ...row, divisions: [] };
    event.divisions.push(row);
    events.set(row.eventId, event);
  }
  return <div className="ap-sapa-award-picker">{[...events.values()].map(event => <fieldset key={event.eventId} disabled={disabled}>
    <legend>{event.eventName}</legend>
    <p className="ap-sapa-reference"><time dateTime={event.eventDate}>{displayDate(event.eventDate)}</time> · 4M event {event.eventId}</p>
    {event.divisions.map(division => <div key={awardSourceKey(division)} className="ap-sapa-award-option">
      <label><input type="checkbox" checked={selected.has(awardSourceKey(division))} onChange={event => onToggle(division, event.target.checked)} />
        <span><strong>{division.divisionName}</strong><SourceBadges row={division} /><small><DivisionCounts row={division} /></small></span>
      </label>
      {isArchivedAwardSource(division) && <button type="button" className="ap-secondary" disabled={disabled}
        aria-label={`Review award identities for ${division.eventName} ${division.divisionName}`} onClick={() => onInspect(division)}>Review award identities</button>}
    </div>)}
  </fieldset>)}</div>;
}

function SourceList({ rows, label, open, disabled, onRemove }) {
  return <details className="ap-sapa-award-sources" open={open}>
    <summary>{label}</summary>
    <ul>{rows.map(row => <li key={awardSourceKey(row)}>
      <span><strong>{row.eventName} · {row.divisionName}</strong><SourceBadges row={row} /><small><time dateTime={row.eventDate}>{displayDate(row.eventDate)}</time> · <DivisionCounts row={row} /></small></span>
      {onRemove && <button type="button" className="ap-secondary" disabled={disabled} aria-label={`Remove ${row.eventName} ${row.divisionName}`} onClick={() => onRemove(row)}>Remove</button>}
    </li>)}</ul>
  </details>;
}

function DivisionCounts({ row }) {
  return <>{row.awardCount.toLocaleString()} public player awards{row.nonpublicAwardCount > 0 && ` · ${row.nonpublicAwardCount.toLocaleString()} withheld for profile privacy`}
    {row.unmatchedAwardCount > 0 && <> · <ReconciliationCount value={row.unmatchedAwardCount} /></>}</>;
}

function ReconciliationCount({ value }) {
  if (!value) return null;
  return <>{value.toLocaleString()} {value === 1 ? 'award slot' : 'award slots'} pending staff reconciliation</>;
}

function SourceBadges({ row }) {
  if (!isArchivedAwardSource(row)) return null;
  return <><span className="ap-sapa-source-badge">Archived</span>
    {row.categoryUnverified && <span className="ap-sapa-source-badge ap-sapa-source-badge-review">Category needs confirmation</span>}</>;
}

function BaselineSummary({ review }) {
  const { baseline, addedPlayerCount, removedPlayerCount } = review;
  if (baseline.source === 'unavailable') return <p className="ap-sapa-award-baseline">A verified previous edition is unavailable for comparison. Player coverage changes are unknown.</p>;
  const previous = baseline.source === 'fourm' ? 'Current 4M edition' : 'Last saved provider edition';
  return <div className="ap-sapa-award-baseline">
    <p><strong>{previous}</strong>{baseline.edition && ` · ${displayDate(baseline.edition)}`} · {baseline.playerCount.toLocaleString()} players</p>
    <p>{addedPlayerCount === null ? 'New player count unknown' : `${addedPlayerCount.toLocaleString()} added`} · {removedPlayerCount.toLocaleString()} removed{baseline.source === 'archive' && ' among matched players'}</p>
    {baseline.unmappedPlayerCount > 0 && <p>{baseline.unmappedPlayerCount.toLocaleString()} previous provider rows had no exact 4M profile match.</p>}
  </div>;
}

function CutoffReview({ review }) {
  const sources = new Map(review.divisions.map(row => [awardSourceKey(row), row]));
  const names = new Map(review.standings.map(row => [row.playerId, row.name]));
  return <details className="ap-sapa-award-sources">
    <summary>Equal points at the cutoff for the best {review.countedLimit} results · {review.tieBreaks.length}</summary>
    <p>For equal points, the newer tournament counts first. On the same date, the lower 4M event ID counts first.</p>
    <ul>{review.tieBreaks.map(tie => <li key={tie.playerId}>
      <strong>{names.get(tie.playerId)} · {tie.points} points</strong>
      <small>Counted · {sources.get(awardSourceKey(tie.counted)).eventName} · {displayDate(tie.counted.eventDate)}</small>
      <small>Additional result · {sources.get(awardSourceKey(tie.additional)).eventName} · {displayDate(tie.additional.eventDate)}</small>
    </li>)}</ul>
  </details>;
}
