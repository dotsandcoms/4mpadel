import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import CircuitStandingsWorkspace from './CircuitStandingsWorkspace.jsx';
import NativeAwardsEditionWorkspace from './NativeAwardsEditionWorkspace.jsx';
import PublicSapaStandingsWorkspace from './PublicSapaStandingsWorkspace.jsx';
import RankingBreakdownWorkspace from './RankingBreakdownWorkspace.jsx';
import SapaArchiveCoverage from './SapaArchiveCoverage.jsx';
import SapaEditionStandings from './SapaEditionStandings.jsx';
import { isSapaMainCategory } from './nativeAwardsEdition.js';
import { rankingPublicationGroups, rankingPublicationLabels, readStandingsCsv, requestSapaMainPublication, standingsCsvLimit } from './sapaMainPublication.js';
import './SapaMainPublicationWorkspace.css';

const editionDate = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const displayDate = value => editionDate.format(new Date(value));
const emptyDraft = { category: 'men', edition: '', reference: '', csv: '' };

export default function SapaMainPublicationWorkspace({ client, session, scopeId, onBack }) {
  const userId = session?.user?.id;
  const [draft, setDraft] = useState(emptyDraft);
  const [editions, setEditions] = useState(null);
  const [review, setReview] = useState(null);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [showAwards, setShowAwards] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const [showPublicStandings, setShowPublicStandings] = useState(false);
  const [showCircuit, setShowCircuit] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const [inputError, setInputError] = useState('');
  const [notice, setNotice] = useState('');
  const [needsReload, setNeedsReload] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  const operation = useRef(null);
  const fileRequest = useRef(0);
  const title = useRef(null);
  const editorTitle = useRef(null);
  const reviewTitle = useRef(null);
  const csvField = useRef(null);
  const breakdownTrigger = useRef(null);
  const awardsTrigger = useRef(null);
  const archiveTrigger = useRef(null);
  const publicStandingsTrigger = useRef(null);
  const circuitTrigger = useRef(null);
  const csvHelp = useId();
  const csvError = useId();
  const groups = editions ? rankingPublicationGroups.filter(group => Object.hasOwn(editions, group.categories[0][0])) : [];
  const currentGroup = groups.find(group => group.categories.some(([category]) => category === draft.category));
  const currentEdition = editions?.[draft.category];
  const hasSapaEdition = currentEdition && isSapaMainCategory(currentEdition.category);
  const showEditor = !showBreakdown && !showAwards && !showArchive && !showPublicStandings;

  const run = useCallback(async (action, payload, expectedRevision) => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(action);
    if (action === 'status') setNeedsReload(true);
    setError('');
    setNotice('');
    let timer;
    const isCurrent = () => operation.current === controller && !controller.signal.aborted;
    try {
      const response = await Promise.race([
        requestSapaMainPublication(client, { userId, scopeId, isCurrent, signal: controller.signal }, action, payload),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('The ranking service timed out.'));
            controller.abort();
          }, 25_000);
        }),
      ]);
      if (!isCurrent()) return;
      if (action === 'status') {
        setEditions(response);
        setNeedsReload(false);
      } else if (action === 'review') {
        if (response.revision !== expectedRevision) {
          setNeedsReload(true);
          throw new Error('The current edition changed. Reload current editions before reviewing again.');
        }
        setReview({ proposal: response, payload });
      } else {
        setEditions(current => ({ ...current, [response.category]: response }));
        setDraft({ ...emptyDraft, category: response.category });
        setReview(null);
        setNotice(`${rankingPublicationLabels[response.category]} · ${displayDate(response.edition)} published for ${response.sourceCount.toLocaleString()} players.`);
      }
    } catch (issue) {
      if (operation.current !== controller) return;
      const message = issue.message || 'The ranking request could not be confirmed.';
      setError(action === 'publish' ? `${message} Reload current editions before reviewing again.` : message);
      if (action === 'publish') {
        setReview(null);
        setNeedsReload(true);
      }
    } finally {
      clearTimeout(timer);
      if (operation.current === controller) {
        operation.current = null;
        setBusy(null);
      }
    }
  }, [client, scopeId, userId]);

  useEffect(() => {
    title.current?.focus();
    run('status');
    return () => {
      operation.current?.abort();
      operation.current = null;
      fileRequest.current++;
    };
  }, [run]);
  useEffect(() => { if (review) reviewTitle.current?.focus(); }, [review]);

  const change = (field, value) => {
    setDraft(current => ({ ...current, [field]: value }));
    setInputError('');
    setError('');
    setNotice('');
  };
  const importFile = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > standingsCsvLimit) {
      setInputError('Choose a CSV up to 1 MB.');
      return;
    }
    const request = ++fileRequest.current;
    setReadingFile(true);
    try {
      const csv = await file.text();
      if (fileRequest.current === request) change('csv', csv);
    } catch {
      if (fileRequest.current === request) setInputError('The CSV could not be read. Select it again or paste the standings.');
    } finally {
      if (fileRequest.current === request) setReadingFile(false);
    }
  };
  const reviewEdition = event => {
    event.preventDefault();
    if (busy || !currentGroup || needsReload || readingFile) return;
    try {
      const rows = readStandingsCsv(draft.csv);
      const reference = draft.reference.trim();
      if (!reference) {
        event.currentTarget.elements.reference.focus();
        setError('Enter the official source reference.');
        return;
      }
      setInputError('');
      run('review', { p_category: draft.category, p_edition: draft.edition, p_reference: reference, p_rows: rows }, editions[draft.category]?.revision ?? 0);
    } catch (issue) {
      setInputError(issue.message);
      csvField.current?.focus();
    }
  };
  const editEdition = () => {
    setReview(null);
    requestAnimationFrame(() => editorTitle.current?.focus());
  };
  const closeBreakdown = () => {
    setShowBreakdown(false);
    requestAnimationFrame(() => breakdownTrigger.current?.focus());
  };
  const closeAwards = () => {
    setShowAwards(false);
    requestAnimationFrame(() => awardsTrigger.current?.focus());
  };
  const closePublicStandings = () => {
    setShowPublicStandings(false);
    requestAnimationFrame(() => publicStandingsTrigger.current?.focus());
  };
  const readAwardPublication = receipt => {
    const { category, edition, editionRevision, reference, standingCount, publishedAt } = receipt;
    setEditions(current => ({ ...current, [category]: { category, edition, revision: editionRevision, reference, sourceCount: standingCount, publishedAt } }));
    setDraft({ ...emptyDraft, category });
  };

  if (showCircuit) return <CircuitStandingsWorkspace key={scopeId + ':' + userId} {...{ client, session, scopeId }}
    onBack={() => { setShowCircuit(false); requestAnimationFrame(() => circuitTrigger.current?.focus()); }} />;

  return <div className="of-workspace ap-sapa-editions">
    {showEditor && <button type="button" className="ap-back-button" disabled={Boolean(busy)} onClick={onBack}>
      <ArrowLeft size={16} aria-hidden="true" /> Back to Federations
    </button>}
    <header className="ap-page-heading ap-sapa-heading"><div>
      <h1 ref={title} tabIndex={-1}>Ranking editions</h1>
      <p className="ap-lede">Prepare ranking editions and review SAPA standings for public release.</p>
    </div>
      {showEditor && !review && <button type="button" className="ap-secondary" ref={circuitTrigger}
        disabled={Boolean(busy) || readingFile} onClick={() => setShowCircuit(true)}>Circuit standings</button>}
    </header>

    <div role="status" className="ap-sapa-notice">
      {busy === 'status' ? 'Loading current editions…' : busy === 'review' ? 'Checking the standings…' : busy === 'publish' ? 'Publishing the reviewed edition…' : notice}
    </div>
    {error && <p className="ap-sapa-error" role="alert">{error}</p>}
    {showEditor && <section className="ap-section ap-sapa-panel" aria-labelledby="sapa-current-editions">
      <div className="ap-sapa-heading">
        <h2 id="sapa-current-editions">Current 4M editions{currentGroup && ` · ${currentGroup.label}`}</h2>
        {!review && <button type="button" className="ap-secondary" disabled={Boolean(busy)} onClick={() => run('status')}>Reload current editions</button>}
      </div>
      {editions && !review && <label className="ap-sapa-category">Ranking category
        <select value={currentGroup ? draft.category : ''} disabled={Boolean(busy) || readingFile || needsReload}
          onChange={event => change('category', event.target.value)}>
          {!currentGroup && <option value="" disabled>Choose an available category</option>}
          {groups.map(group => <optgroup key={group.label} label={group.label}>
            {group.categories.map(([category]) => <option key={category} value={category}>{rankingPublicationLabels[category]}</option>)}
          </optgroup>)}
        </select>
      </label>}
      {currentGroup && <dl className="ap-sapa-current">
        {currentGroup.categories.map(([category, label]) => {
          const current = editions[category];
          return <div key={category}>
            <dt>{label}</dt>
            <dd>{current ? <>
              <strong><time dateTime={current.edition}>{displayDate(current.edition)}</time> · {current.sourceCount.toLocaleString()} players</strong>
              <span>{current.reference}</span>
            </> : 'No 4M edition published yet.'}</dd>
          </div>;
        })}
      </dl>}
      {!review && currentGroup && !needsReload && <div className="ap-sapa-actions">
        {isSapaMainCategory(draft.category) && <button type="button" className="ap-secondary" ref={archiveTrigger}
          disabled={Boolean(busy) || readingFile} onClick={() => setShowArchive(true)}>Review archive coverage</button>}
        {currentEdition && <button type="button" className="ap-secondary" ref={breakdownTrigger} disabled={Boolean(busy) || readingFile}
          onClick={() => setShowBreakdown(true)}>Manage points breakdown</button>}
        {hasSapaEdition && <button type="button" className="ap-secondary" ref={publicStandingsTrigger} disabled={Boolean(busy) || readingFile}
          onClick={() => setShowPublicStandings(true)}>Review public standings</button>}
      </div>}
      {editions && !currentGroup && <p>The selected circuit is unavailable on this connection. Choose an available category to prepare an edition.</p>}
    </section>}

    {showBreakdown && currentEdition && <RankingBreakdownWorkspace key={`${scopeId}:${userId}:${currentEdition.category}:${currentEdition.revision}`}
      client={client} userId={userId} scopeId={scopeId} edition={currentEdition} onBack={closeBreakdown}
      onReloadEdition={() => { closeBreakdown(); void run('status'); }} />}

    {showPublicStandings && hasSapaEdition && <PublicSapaStandingsWorkspace key={`${scopeId}:${userId}:${currentEdition.category}:${currentEdition.revision}`}
      client={client} userId={userId} scopeId={scopeId} edition={currentEdition} onBack={closePublicStandings}
      onReloadEdition={() => { closePublicStandings(); void run('status'); }} />}

    {showAwards && isSapaMainCategory(draft.category) && <NativeAwardsEditionWorkspace key={`${scopeId}:${userId}:${draft.category}`}
      client={client} userId={userId} scopeId={scopeId} category={draft.category} current={currentEdition} onBack={closeAwards}
      onReload={() => { closeAwards(); void run('status'); }} onPublished={readAwardPublication} />}

    {showArchive && <SapaArchiveCoverage key={`${scopeId}:${userId}:${draft.category}`} client={client} userId={userId}
      category={draft.category} onBack={() => {
        setShowArchive(false);
        requestAnimationFrame(() => archiveTrigger.current?.focus());
      }} />}

    {showEditor && (review ? <EditionReview review={review.proposal} titleRef={reviewTitle} busy={Boolean(busy)} onEdit={editEdition}
      onPublish={() => run('publish', { ...review.payload, p_review_key: review.proposal.reviewKey })} /> : currentGroup && !needsReload &&
      <section className="ap-section ap-sapa-panel" aria-labelledby="sapa-new-edition">
        <div className="ap-sapa-heading">
          <h2 ref={editorTitle} id="sapa-new-edition" tabIndex={-1}>Prepare an edition</h2>
          {isSapaMainCategory(draft.category) && <button type="button" className="ap-secondary" ref={awardsTrigger} disabled={Boolean(busy) || readingFile}
            onClick={() => { setNotice(''); setShowAwards(true); }}>Build from 4M awards</button>}
        </div>
        <form onSubmit={reviewEdition}>
          <fieldset className="of-fields ap-sapa-fields" disabled={Boolean(busy) || readingFile}>
            <label>Edition date<input required type="date" value={draft.edition} onChange={event => change('edition', event.target.value)} /></label>
            <label>Official source reference<input required name="reference" type="text" maxLength={200}
              autoComplete="off" value={draft.reference} onChange={event => change('reference', event.target.value)} /></label>
            <div className="ap-sapa-wide ap-sapa-csv">
              <p id={csvHelp}>Upload or paste the full approved standings. Use the header <code>playerId,rank,points</code> and each player’s 4M ID.</p>
              <label>Upload CSV<input type="file" accept=".csv,text/csv" aria-describedby={csvHelp} onChange={importFile} /></label>
              <label>Standings CSV<textarea ref={csvField} rows={6} spellCheck={false} autoComplete="off" value={draft.csv}
                aria-invalid={Boolean(inputError)} aria-describedby={`${csvHelp}${inputError ? ' ' + csvError : ''}`}
                onChange={event => change('csv', event.target.value)} /></label>
              {inputError && <p id={csvError} className="ap-sapa-error" role="alert">{inputError}</p>}
            </div>
          </fieldset>
          <div className="ap-sapa-actions"><button type="submit" className="ap-primary" disabled={Boolean(busy) || readingFile}>Review standings</button></div>
        </form>
      </section>)}
  </div>;
}

function EditionReview({ review, titleRef, busy, onEdit, onPublish }) {
  return <section className="ap-section ap-sapa-panel" aria-labelledby="sapa-review-edition">
    <h2 ref={titleRef} id="sapa-review-edition" tabIndex={-1}>Review standings</h2>
    <p><strong>{rankingPublicationLabels[review.category]} · <time dateTime={review.edition}>{displayDate(review.edition)}</time> · {review.sourceCount.toLocaleString()} players</strong></p>
    <p className="ap-sapa-reference">{review.reference}</p>
    <p>{isSapaMainCategory(review.category)
      ? 'Publish this edition for SAPA tournament seeding. Review public standings separately when the points breakdown is ready.'
      : 'Publishing makes this the current edition for this category on 4M.'}</p>
    <SapaEditionStandings rows={review.rows} busy={busy} />
    <div className="ap-sapa-actions">
      <button type="button" className="ap-secondary" disabled={busy} onClick={onEdit}>Back to editing</button>
      <button type="button" className="ap-primary" disabled={busy} onClick={onPublish}>Publish edition</button>
    </div>
  </section>;
}
