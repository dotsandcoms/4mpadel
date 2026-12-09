import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { requestPublicSapaStandings } from './publicSapaStandings.js';
import { rankingPublicationLabels } from './sapaMainPublication.js';

const dateFormat = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const displayDate = date => dateFormat.format(new Date(date));
const number = new Intl.NumberFormat('en-ZA');

export default function PublicSapaStandingsWorkspace({ client, userId, scopeId, edition, onBack, onReloadEdition }) {
  const [review, setReview] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [published, setPublished] = useState(null);
  const headingId = useId();
  const heading = useRef(null);
  const operation = useRef(null);

  const run = useCallback(async (reviewed = null) => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    const isCurrent = () => operation.current === controller && !controller.signal.aborted;
    setConfirmed(false);
    setBusy(reviewed ? 'publish' : 'review');
    setError(null);
    let timer;
    try {
      const receipt = await Promise.race([
        requestPublicSapaStandings(client, { userId, scopeId, isCurrent, signal: controller.signal }, edition, reviewed),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('The standings service timed out.'));
            controller.abort();
          }, 25_000);
        }),
      ]);
      if (!isCurrent()) return;
      if (reviewed) {
        setReview(null);
        setPublished(receipt);
        heading.current?.focus();
      } else {
        setReview(receipt);
      }
    } catch (issue) {
      if (operation.current !== controller) return;
      setReview(null);
      const reload = Boolean(reviewed) || issue.code === '40001';
      const message = issue.message || '4M could not verify the public standings.';
      setError({ code: issue.code, reload, message: reviewed && issue.code !== 'unsupported'
        ? `${message} Reload current editions and review the public standings again.` : message });
    } finally {
      clearTimeout(timer);
      if (operation.current === controller) {
        operation.current = null;
        setBusy(null);
      }
    }
  }, [client, edition, scopeId, userId]);

  useLayoutEffect(() => {
    heading.current?.focus();
    void run();
    return () => {
      operation.current?.abort();
      operation.current = null;
    };
  }, [run]);

  return <section className="ap-section ap-sapa-panel" aria-labelledby={headingId}>
    <div className="ap-sapa-heading">
      <h2 id={headingId} ref={heading} tabIndex={-1}>Public standings</h2>
      <button type="button" className="ap-secondary" disabled={Boolean(busy)} onClick={onBack}>Back to ranking editions</button>
    </div>
    <p><strong>{rankingPublicationLabels[edition.category]} · <time dateTime={edition.edition}>{displayDate(edition.edition)}</time></strong></p>
    <div className="ap-sapa-notice" role="status">{busy === 'review' ? 'Checking public standings…'
      : busy === 'publish' ? 'Publishing standings on 4M…'
        : published ? 'This edition and its points breakdown are now public on 4M.' : ''}</div>
    {error && <p className="ap-sapa-error" role="alert">{error.message}</p>}
    {error && error.code !== 'unsupported' && <div className="ap-sapa-actions">
      <button type="button" className="ap-secondary" onClick={error.reload ? onReloadEdition : () => run()}>
        {error.reload ? 'Reload current editions' : 'Review standings again'}
      </button>
    </div>}

    {review && <>
      <p className="ap-sapa-reference">Edition {review.revision} · Points breakdown {review.breakdownRevision}</p>
      <CoverageSummary coverage={review.coverage} publicRevision={review.publicRevision} />
      <dl className="ap-sapa-current ap-sapa-public-counts">
        <Count label="Players in this edition" value={review.changes.publicCount} />
        {review.publicRevision !== null && <>
          <Count label="Players added" value={review.changes.added} />
          <Count label="Players removed" value={review.changes.removed} />
          <Count label="Players with changed points" value={review.changes.pointsChanged} />
        </>}
      </dl>
      {review.coverage.status === 'verified' && <form onSubmit={event => {
        event.preventDefault();
        if (confirmed) void run(review);
      }}>
        <div className="ap-sapa-confirm-edition">
          <label><input type="checkbox" checked={confirmed} disabled={Boolean(busy)} onChange={event => setConfirmed(event.target.checked)} />
            I confirm this edition and its reviewed points breakdown are ready for the public 4M website and app.</label>
        </div>
        <div className="ap-sapa-actions">
          <button type="submit" className="ap-primary" disabled={Boolean(busy) || !confirmed}>Publish public standings</button>
        </div>
      </form>}
    </>}
  </section>;
}

function Count({ label, value }) {
  return <div><dt>{label}</dt><dd><strong>{number.format(value)}</strong></dd></div>;
}

function CoverageSummary({ coverage, publicRevision }) {
  if (publicRevision !== null) return <p>Changes compared with public 4M edition {publicRevision}.</p>;
  if (coverage.status === 'missing') return <p className="ap-sapa-error" role="status">A verified saved SAPA edition is required for the first public release. Check the archive for the previously published standings.</p>;
  if (coverage.status === 'verified') return <p>Historical coverage verified against the saved SAPA edition from {displayDate(coverage.edition)} with {number.format(coverage.playerCount)} players.</p>;
  return <div className="ap-sapa-award-baseline">
    <p className="ap-sapa-error" role="status">Historical coverage needs review. Reconcile the saved SAPA standings before publishing.</p>
    {coverage.edition && <dl className="ap-sapa-current ap-sapa-public-counts">
      <Count label="Players in the saved edition" value={coverage.playerCount} />
      <Count label="Unmatched player identities" value={coverage.unmatchedCount} />
      <Count label="Players with different or missing points" value={coverage.changedCount} />
    </dl>}
  </div>;
}
