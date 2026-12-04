import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { Dialog } from './PlayersWorkspace.jsx';
import RecordLoading from './RecordLoading.jsx';
import { loadPlayerHistoryReview, loadPlayerParticipationEvidence, playerHistoryPageSize, playerHistoryStatuses, queueReviewedPlayerHistory } from './playerHistoryReview.js';
import './EventMigrationReview.css';

const number = new Intl.NumberFormat('en-ZA');
const date = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const captureLabels = {
  idle: 'Capture available', queued: 'Capture queued', running: 'Capturing', retry: 'Retry scheduled',
  gap: 'Capture needs review', complete: 'Capture finished', blocked: 'Capture blocked',
};
const evidenceNotes = {
  missing_link: 'This 4M player has no saved RankedIn ID.',
  invalid_link: 'Check the RankedIn ID on this player’s profile before capturing history.',
  shared_link: 'More than one approved player has this RankedIn ID. Resolve the duplicate before capturing history.',
  profile_unverified: '4M needs a verified RankedIn player profile before checking match history.',
  archive_missing: 'The RankedIn profile is linked. Its complete match history still needs to be captured.',
  archive_unverified: '4M has a saved capture that needs more evidence before it can show the match history.',
};
const issueLabels = {
  profile_identity_unverified: 'RankedIn did not confirm the linked player identity.',
  player_match_feed_placeholder: 'RankedIn returned an incomplete match feed.',
  player_match_id_unavailable: 'RankedIn did not provide the player’s internal match history ID.',
  player_match_total_missing: 'RankedIn did not provide a verifiable match total.',
  player_match_total_inconsistent: 'The match total changed between RankedIn pages.',
  player_match_rows_unverified: 'Some match records could not be verified.',
  player_match_identity_unverified: '4M could not confirm that all captured matches belong to this player.',
  player_match_career_incomplete: 'The career record and captured matches do not agree.',
  player_match_profile_unavailable: 'RankedIn’s player profile was unavailable during verification.',
  player_match_cursor_incomplete: 'Some match pages are missing from the capture.',
  rate_limited: 'RankedIn paused requests. The worker will retry when the wait ends.',
};
const receiptLabels = { queued: 'Capture queued', running: 'Capture already running', already_queued: 'Capture already scheduled' };

function CaptureTime({ value }) {
  return <time dateTime={value}>{date.format(new Date(value))} SAST</time>;
}

function ParticipationEvidence({ client, playerId, rankedinId }) {
  const [coverage, setCoverage] = useState(undefined);
  useEffect(() => {
    const controller = new AbortController();
    loadPlayerParticipationEvidence({ client, playerId, rankedinId, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setCoverage(result);
    });
    return () => controller.abort();
  }, [client, playerId, rankedinId]);
  if (coverage === undefined) return <p>Checking the past-event archive…</p>;
  if (!coverage) return <p>Past-event archive unavailable.</p>;
  return <p>{number.format(coverage.total)} verified past {coverage.total === 1 ? 'event' : 'events'} · Updated <CaptureTime value={coverage.updatedAt} /></p>;
}

function PlayerHistoryRow({ client, row, open, confirmed, busy, onToggle, onReview, onCancel, onQueue }) {
  const detailId = useId();
  const reviewButton = useRef(null);
  const cancelButton = useRef(null);
  const { label, tone } = playerHistoryStatuses[row.status];
  const matches = row.verifiedMatches;
  const canRequest = row.reviewToken && !['queued', 'running', 'retry', 'blocked'].includes(row.captureStatus);
  const hasEvidence = row.status === 'verified';

  useEffect(() => { if (confirmed) cancelButton.current?.focus(); }, [confirmed]);

  return <li className="emr-row">
    <button type="button" className="emr-row-toggle" aria-expanded={open} aria-controls={detailId} disabled={busy} onClick={onToggle}>
      <span className="emr-event-name"><strong>{row.displayName}</strong><small>4M #{row.playerId}{row.rankedinId && ` · RankedIn ${row.rankedinId}`}</small></span>
      <span className="emr-row-status"><span className={`ap-status ap-status--${tone}`}>{label}</span>
        {row.captureStatus && row.captureStatus !== 'idle' && <span className="ap-status ap-status--neutral">{captureLabels[row.captureStatus]}</span>}
      </span>
      <ChevronDown size={17} aria-hidden="true" />
    </button>
    <div id={detailId} className="emr-detail" hidden={!open}>
      {open && <>
        <div className="emr-detail-context">
          {hasEvidence ? <p>{number.format(matches)} verified {matches === 1 ? 'match' : 'matches'} · Updated <CaptureTime value={row.verifiedAt} /></p>
            : <p>{evidenceNotes[row.unavailableReason || row.status]}</p>}
          {row.rankedinId && ['verified', 'unavailable'].includes(row.status) && <ParticipationEvidence
            key={`${row.playerId}:${row.rankedinId}`} client={client} playerId={row.playerId} rankedinId={row.rankedinId} />}
          {row.captureAt && <span>Last capture <CaptureTime value={row.captureAt} /></span>}
        </div>
        {row.captureIssue && <p className="emr-warning">{issueLabels[row.captureIssue] || 'The worker recorded a source issue while capturing this history.'}</p>}
        {canRequest && !confirmed && <div className="emr-row-actions">
          <button type="button" ref={reviewButton} className="ap-secondary" onClick={onReview} disabled={busy}>Review capture</button>
        </div>}
        {canRequest && confirmed && <section className="emr-confirm" aria-label="Confirm player history capture">
          <h3>Queue history capture for {row.displayName}?</h3>
          <p>4M will {row.captureStage === 'profile' ? 'check the linked profile' : 'capture the match history'} for RankedIn {row.rankedinId} in the background.</p>
          {hasEvidence && <p>The verified history stays available while the capture runs.</p>}
          <div className="emr-row-actions">
            <button type="button" ref={cancelButton} className="ap-secondary" disabled={busy} onClick={() => {
              onCancel();
              requestAnimationFrame(() => reviewButton.current?.focus());
            }}>Cancel</button>
            <button type="button" className="ap-primary" onClick={onQueue} disabled={busy}>{busy ? 'Queuing…' : 'Queue capture'}</button>
          </div>
        </section>}
      </>}
    </div>
  </li>;
}

export default function PlayerHistoryReview({ client, expectedUserId, scopeId, onClose }) {
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState({ search: '', status: '', page: 1 });
  const [response, setResponse] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [confirmedId, setConfirmedId] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(null);
  const feedbackRef = useRef(null);
  const current = response?.query === query ? response : null;
  const result = current?.result;
  const pages = Math.max(1, Math.ceil((result?.total || 0) / playerHistoryPageSize));

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      setResponse({ query, error: 'Loading timed out. Refresh to try again.' });
    }, 20000);
    loadPlayerHistoryReview({ client, ...query, signal: controller.signal }).then(result => {
      const lastPage = Math.max(1, Math.ceil(result.total / playerHistoryPageSize));
      if (controller.signal.aborted) return;
      if (query.page > lastPage) {
        setQuery({ ...query, page: lastPage });
      } else {
        setResponse({ query, result });
      }
    }).catch(error => {
      if (!controller.signal.aborted) setResponse({ query, error: error.message });
    }).finally(() => clearTimeout(timer));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [client, query]);

  useEffect(() => () => { active.current = null; }, [client, expectedUserId, scopeId]);
  useEffect(() => { if (feedback) feedbackRef.current?.focus(); }, [feedback]);

  function changeQuery(change) {
    setOpenId(null);
    setConfirmedId(null);
    setFeedback(null);
    setQuery({ ...query, page: 1, ...change });
  }

  async function queue(row) {
    if (active.current || confirmedId !== row.playerId || !result?.rows.includes(row)) return;
    const request = {};
    active.current = request;
    const isCurrent = () => active.current === request;
    setBusy(true);
    setFeedback(null);
    try {
      const receipt = await queueReviewedPlayerHistory({ client, row, expectedUserId, scopeId, isCurrent });
      if (isCurrent()) setFeedback({ message: `${receiptLabels[receipt]} for ${row.displayName}.` });
    } catch (error) {
      if (isCurrent()) setFeedback({ error: true, message: error.message });
    } finally {
      if (isCurrent()) {
        active.current = null;
        setBusy(false);
        setConfirmedId(null);
        setQuery({ ...query });
      }
    }
  }

  return <Dialog title="Player history review" kicker="4M Padel · Calendar" className="emr-dialog" busy={busy}
    onClose={() => { if (!active.current) onClose(); }}>
    <div className="emr-body">
      <div className="emr-intro">
        <p>Check saved match histories and past events. Review a player to see archive coverage and match capture status.</p>
        <button type="button" className="ap-secondary" disabled={busy || !current} onClick={() => changeQuery({ page: query.page })}>
          <RefreshCw size={16} aria-hidden="true" /> Refresh history status
        </button>
      </div>
      {result && <dl className="emr-sources" aria-label="Player history coverage">
        {Object.values(playerHistoryStatuses).map(({ summary, label }) => <div key={summary}>
          <dt>{label}</dt><dd>{number.format(result.summary[summary])}</dd>
        </div>)}
      </dl>}
      <form className="emr-filters" onSubmit={event => { event.preventDefault(); changeQuery({ search: draft.trim() }); }}>
        <label className="emr-search">Search players<input type="search" value={draft} maxLength={160} placeholder="Player name or ID…"
          onChange={event => setDraft(event.target.value)} disabled={busy} /></label>
        <label>History status<select value={query.status} onChange={event => changeQuery({ status: event.target.value })} disabled={busy}>
          <option value="">All statuses</option>
          {Object.entries(playerHistoryStatuses).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <button type="submit" className="ap-secondary" disabled={busy}>Search</button>
      </form>
      {feedback && <p ref={feedbackRef} tabIndex={-1} role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'emr-warning' : 'emr-notice'}>{feedback.message}</p>}
      {!current && <RecordLoading label="Checking player histories…" detail="Checking which saved histories meet 4M’s verification requirements." />}
      {current?.error && <p role="alert" className="emr-warning">{current.error}</p>}
      {result?.rows.length === 0 && <p className="emr-message">No player histories match these filters.</p>}
      {result?.rows.length > 0 && <ul className="emr-events" aria-label="Player histories">
        {result.rows.map(row => <PlayerHistoryRow key={row.playerId} client={client} row={row} open={openId === row.playerId}
          confirmed={confirmedId === row.playerId} busy={busy} onReview={() => setConfirmedId(row.playerId)} onCancel={() => setConfirmedId(null)}
          onToggle={() => { setConfirmedId(null); setOpenId(openId === row.playerId ? null : row.playerId); }} onQueue={() => queue(row)} />)}
      </ul>}
    </div>
    <footer className="emr-footer">
      {result?.total > 0 && <nav className="emr-pagination" aria-label="Player history pages">
        <span role="status">{number.format(result.total)} {result.total === 1 ? 'player' : 'players'} · Page {query.page} of {pages}</span>
        <div className="cw-actions">
          <button type="button" className="ap-secondary" disabled={busy || query.page <= 1} onClick={() => changeQuery({ page: query.page - 1 })}>Previous</button>
          <button type="button" className="ap-secondary" disabled={busy || query.page >= pages} onClick={() => changeQuery({ page: query.page + 1 })}>Next</button>
        </div>
      </nav>}
      <button type="button" className="ap-secondary emr-done" onClick={onClose} disabled={busy}>Done</button>
    </footer>
  </Dialog>;
}
