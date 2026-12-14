import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { NATIVE_CIRCUIT_RANKINGS } from './competition/sapa-main-ranking-edition.ts';
import { rankingPublicationGroups, rankingPublicationLabels } from './sapaMainPublication.js';
import { circuitFileLimit, readCircuitStandingsFile, requestCircuitStandings } from './circuitStandingsPublication.js';
import SapaEditionStandings from './SapaEditionStandings.jsx';

const formatDay = new Intl.DateTimeFormat('en-ZA', { day:'numeric', month:'short', year:'numeric', timeZone:'UTC' });
const displayDay = value => formatDay.format(new Date(value));

function EditionDetails({ category, edition, count, reference }) {
  return <dl className="ap-sapa-current">
    <div><dt>Category</dt><dd>{rankingPublicationLabels[category]}</dd></div>
    <div><dt>Edition date</dt><dd><time dateTime={edition}>{displayDay(edition)}</time></dd></div>
    <div><dt>Players</dt><dd>{count.toLocaleString()}</dd></div>
    <div><dt>Official source reference</dt><dd><span>{reference}</span></dd></div>
  </dl>;
}

export default function CircuitStandingsWorkspace({ client, session, scopeId, onBack }) {
  const userId = session?.user?.id;
  const [file, setFile] = useState(null);
  const [review, setReview] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [fileError, setFileError] = useState('');
  const [receipt, setReceipt] = useState(null);
  const heading = useRef(null);
  const editorHeading = useRef(null);
  const reviewHeading = useRef(null);
  const operation = useRef(null);
  const fileVersion = useRef(0);
  const uploadHelp = useId();
  const uploadError = useId();
  const panelId = useId();

  useEffect(() => {
    heading.current?.focus();
    return () => {
      operation.current?.abort();
      operation.current = null;
      fileVersion.current++;
    };
  }, []);
  useEffect(() => { if (review) reviewHeading.current?.focus(); }, [review]);

  const loadFile = async event => {
    const selected = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!selected) return;
    const version = ++fileVersion.current;
    setFile(null);
    setReceipt(null);
    setFileError('');
    setError('');
    if (selected.size > circuitFileLimit) {
      setFileError('Choose a JSON file up to 1 MB.');
      return;
    }
    setBusy('read');
    try {
      const payload = readCircuitStandingsFile(await selected.text());
      if (version === fileVersion.current) setFile({ name:selected.name, payload });
    } catch (issue) {
      if (version === fileVersion.current) setFileError(issue.message || 'The file could not be read. Select it again.');
    } finally {
      if (version === fileVersion.current) setBusy('');
    }
  };

  const backToFile = () => {
    setReview(null);
    setConfirmed(false);
    requestAnimationFrame(() => editorHeading.current?.focus());
  };

  const submit = async event => {
    event.preventDefault();
    if (!file || busy || operation.current || (review && !confirmed)) return;
    const publication = Boolean(review);
    const controller = new AbortController();
    operation.current = controller;
    const isCurrent = () => operation.current === controller && !controller.signal.aborted;
    setBusy(publication ? 'publish' : 'review');
    setError('');
    let timer;
    try {
      const response = await Promise.race([
        requestCircuitStandings(client, { userId, scopeId, isCurrent, signal:controller.signal }, file.payload, review),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(publication ? 'The publication timed out. Confirm and retry this edition.'
              : 'The review timed out. Review the file again.'));
            controller.abort();
          }, 25_000);
        }),
      ]);
      if (!isCurrent()) return;
      if (publication) {
        setReceipt(response);
        setReview(null);
        setConfirmed(false);
        setFile(null);
      } else setReview(response);
    } catch (issue) {
      if (operation.current !== controller) return;
      if (publication) setConfirmed(false);
      if (publication && issue.code === '40001') {
        setError('The published edition or this review changed. Review the uploaded file again.');
        backToFile();
      } else setError(issue.message || '4M could not complete this request. Try again.');
    } finally {
      clearTimeout(timer);
      if (operation.current === controller) {
        operation.current = null;
        setBusy('');
      }
    }
  };

  return <div className="of-workspace ap-sapa-editions">
    <button type="button" className="ap-back-button" disabled={Boolean(busy)} onClick={onBack}>
      <ArrowLeft size={16} aria-hidden="true" /> Back to ranking editions
    </button>
    <header className="ap-page-heading"><div>
      <h1 ref={heading} tabIndex={-1}>Circuit standings</h1>
      <p className="ap-lede">Review and publish approved Broll Pro Tour and SA Grand Tour standings.</p>
    </div></header>
    <p role="status" className="ap-sapa-notice">
      {busy === 'read' && 'Validating the file…'}
      {busy === 'review' && 'Checking standings against 4M players…'}
      {busy === 'publish' && 'Publishing the reviewed standings…'}
      {receipt && rankingPublicationLabels[receipt.category] + ' · ' + displayDay(receipt.edition)
        + ' published for ' + receipt.sourceCount.toLocaleString() + ' players.'}
    </p>
    {error && <p className="ap-sapa-error" role="alert">{error}</p>}
    <section className="ap-section ap-sapa-panel" aria-labelledby={panelId}>
      {review ? <>
        <h2 id={panelId} ref={reviewHeading} tabIndex={-1}>Review circuit standings</h2>
        <EditionDetails category={review.category} edition={review.edition} count={review.sourceCount} reference={review.reference} />
        <p>{review.previousRevision ? 'Current public revision ' + review.previousRevision + '.' : 'First 4M publication for this category.'}</p>
        <SapaEditionStandings rows={review.rows} busy={Boolean(busy)} />
        <form className="ap-sapa-confirm-edition" onSubmit={submit}>
          <label><input type="checkbox" checked={confirmed} disabled={Boolean(busy)}
            onChange={event => setConfirmed(event.target.checked)} />
            Publish these standings as the current edition for this category on 4M.
          </label>
          <div className="ap-sapa-actions">
            <button type="button" className="ap-secondary" disabled={Boolean(busy)} onClick={backToFile}>Back to file</button>
            <button type="submit" className="ap-primary" disabled={!confirmed || Boolean(busy)}>Publish circuit standings</button>
          </div>
        </form>
      </> : <>
        <h2 id={panelId} ref={editorHeading} tabIndex={-1}>Upload approved standings</h2>
        <form onSubmit={submit}>
          <fieldset className="of-fields ap-sapa-fields" disabled={Boolean(busy)}>
            <div className="ap-sapa-wide ap-sapa-csv">
              <p id={uploadHelp}>Use the complete approved JSON file for one category. Keep 4M player IDs and decimal points in quotes.</p>
              <details><summary>See the file format and category codes</summary>
                <p><code>{'{"category":"broll-men","edition":"2026-12-01","sourceReference":"Approved standings reference","sourceCount":1,"rows":[{"playerId":"101","rank":1,"points":"120.5"}]}'}</code></p>
                {rankingPublicationGroups.filter(group => Object.hasOwn(NATIVE_CIRCUIT_RANKINGS, group.categories[0][0]))
                  .map(group => <p key={group.label}><strong>{group.label}</strong> {group.categories.map(([category]) => category).join(', ')}</p>)}
              </details>
              <label>Standings JSON file<input type="file" accept=".json,application/json"
                aria-describedby={fileError ? uploadHelp + ' ' + uploadError : uploadHelp}
                aria-invalid={fileError ? true : undefined} onChange={loadFile} /></label>
              {fileError && <p id={uploadError} className="ap-sapa-error" role="alert">{fileError}</p>}
            </div>
          </fieldset>
          {file && <>
            <p className="ap-sapa-reference">{file.name}</p>
            <EditionDetails category={file.payload.p_category} edition={file.payload.p_edition}
              count={file.payload.p_source_count} reference={file.payload.p_source_reference} />
          </>}
          <div className="ap-sapa-actions">
            <button type="submit" className="ap-primary" disabled={!file || Boolean(busy)}>Review uploaded standings</button>
          </div>
        </form>
      </>}
    </section>
  </div>;
}
