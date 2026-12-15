import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { Dialog } from './PlayersWorkspace.jsx';
import RecordLoading from './RecordLoading.jsx';
import {
  canQueuePlayerParticipation, loadPlayerHistoryReview, loadPlayerParticipationArchive, loadPlayerTournamentCoverage,
  playerHistoryPageSize, playerHistoryStatuses, queueReviewedPlayerHistory, queueReviewedPlayerParticipation,
} from './playerHistoryReview.js';
import './EventMigrationReview.css';

const number = new Intl.NumberFormat('en-ZA');
const date = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const savedHistoryLabels = {
  verifiedWithMatches: 'Complete match archives', verifiedZero: 'Verified zero-match profiles',
  legacyOnly: 'Legacy cache only', legacyFreshWithin7Days: 'Refreshed in the last 7 days',
};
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
  player_participation_cursor_incomplete: 'Some past-event pages are missing from the capture.',
  player_participation_total_missing: 'RankedIn did not provide a verifiable past-event total.',
  player_participation_total_inconsistent: 'The past-event total changed between RankedIn pages.',
  player_participation_rows_unverified: 'Some past-event records could not be verified.',
  player_participation_duplicate_event: 'RankedIn returned duplicate past-event records.',
  player_participation_identity_unverified: '4M could not confirm that the captured events belong to this player.',
  player_participation_profile_unavailable: 'RankedIn’s player profile was unavailable during verification.',
  rate_limited: 'RankedIn paused requests. The worker will retry when the wait ends.',
};
const receiptLabels = { queued: 'Capture queued', running: 'Capture already running', already_queued: 'Capture already scheduled' };
const archiveStatusLabels = {
  idle: 'available', queued: 'queued', running: 'in progress', retry: 'retry scheduled',
  gap: 'needs review', complete: 'finished', blocked: 'blocked',
};
const archiveReceiptLabels = { queued: 'queued', running: 'already running', already_queued: 'already scheduled' };
const archiveStageLabel = stage => stage === 'profile' ? 'RankedIn profile check' : 'Past-event capture';
const archiveQueueLabels = {
  idle: 'Queue past-event capture', queued: 'Prioritize past-event capture',
  gap: 'Retry past-event capture', complete: 'Queue past-event capture',
};

function CaptureTime({ value }) {
  return <time dateTime={value}>{date.format(new Date(value))} SAST</time>;
}

function CaptureAction({ confirmed, busy, reviewLabel, queueLabel, title, onReview, onCancel, onQueue, children }) {
  const titleId = useId();
  const reviewButton = useRef(null);
  const cancelButton = useRef(null);
  useEffect(() => { if (confirmed) cancelButton.current?.focus(); }, [confirmed]);

  if (!confirmed) return <div className="emr-row-actions">
    <button type="button" ref={reviewButton} className="ap-secondary" onClick={onReview} disabled={busy}>{reviewLabel}</button>
  </div>;
  return <section className="emr-confirm" aria-labelledby={titleId}>
    <h3 id={titleId}>{title}</h3>
    {children}
    <div className="emr-row-actions">
      <button type="button" ref={cancelButton} className="ap-secondary" disabled={busy} onClick={() => {
        onCancel();
        requestAnimationFrame(() => reviewButton.current?.focus());
      }}>Cancel</button>
      <button type="button" className="ap-primary" onClick={onQueue} disabled={busy}>{busy ? 'Queuing…' : queueLabel}</button>
    </div>
  </section>;
}

function ParticipationArchive({ client, row, refresh, confirmed, busy, onReview, onCancel, onQueue }) {
  const [response, setResponse] = useState(null);
  const { playerId, rankedinId, displayName } = row;
  useEffect(() => {
    const controller = new AbortController();
    const fail = message => setResponse(previous => ({ coverage: previous?.coverage, error: message, refresh }));
    const timer = setTimeout(() => {
      controller.abort();
      fail('Checking past-event capture timed out. Refresh history status to try again.');
    }, 20000);
    loadPlayerParticipationArchive({ client, playerId, rankedinId, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setResponse({ ...result, refresh });
    }).catch(() => {
      if (!controller.signal.aborted) fail('Could not load past-event capture. Refresh history status to try again.');
    }).finally(() => clearTimeout(timer));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [client, playerId, rankedinId, refresh]);

  const current = response?.refresh === refresh ? response : null;
  const coverage = response?.coverage;
  const capture = current?.capture;
  const queueLabel = archiveQueueLabels[capture?.captureStatus];
  return <section className="emr-player-archive" aria-label="Past-event archive">
    <div className="emr-detail-context">
      {coverage ? <p>{number.format(coverage.total)} verified past {coverage.total === 1 ? 'event' : 'events'} · Updated <CaptureTime value={coverage.updatedAt} /></p>
        : response && <p>Past-event archive unavailable.</p>}
      <p role="status">{!current ? 'Checking the past-event archive…'
        : capture && `${archiveStageLabel(capture.stage)} ${archiveStatusLabels[capture.captureStatus]}`}</p>
      {capture?.captureAt && <span>Last attempt <CaptureTime value={capture.captureAt} /></span>}
    </div>
    {current?.error && <p className="emr-warning" role="status">{current.error}</p>}
    {capture?.captureIssue && <p className="emr-warning">{issueLabels[capture.captureIssue] || 'The worker recorded a source issue while capturing past events.'}</p>}
    {canQueuePlayerParticipation(capture) && <CaptureAction confirmed={confirmed} busy={busy}
      reviewLabel="Review past-event capture" queueLabel={queueLabel} title={`${queueLabel} for ${displayName}?`}
      onReview={onReview} onCancel={onCancel} onQueue={() => onQueue(capture)}>
      <p>4M will {capture.stage === 'profile' ? 'check the linked profile before capturing past events' : 'capture the published past events'} for RankedIn {rankedinId} in the background.</p>
      {capture.captureStatus === 'queued' && <p>The next Past Events capture can pick up this review.</p>}
      {coverage && <p>The verified past events stay available while the capture runs.</p>}
    </CaptureAction>}
  </section>;
}

function TournamentArchiveCoverage({ client, playerId, rankedinId, refresh }) {
  const [reply, setReply] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const publish = value => setReply({ ...value, client, playerId, rankedinId, refresh });
    const timeout = setTimeout(() => {
      controller.abort();
      publish({ error: 'Checking tournament results timed out.' });
    }, 20000);
    loadPlayerTournamentCoverage({ client, playerId, rankedinId, signal: controller.signal })
      .then(coverage => { if (!controller.signal.aborted) publish({ coverage }); })
      .catch(error => { if (!controller.signal.aborted) publish({ error: error.message }); })
      .finally(() => clearTimeout(timeout));
    return () => { controller.abort(); clearTimeout(timeout); };
  }, [client, playerId, rankedinId, refresh]);
  const current = reply?.client === client && reply.playerId === playerId
    && reply.rankedinId === rankedinId && reply.refresh === refresh ? reply : null;
  const coverage = current?.coverage;
  return <section className="emr-player-archive" aria-label="Saved tournament results">
    <div className="emr-detail-context" role="status">
      {!current ? <p>Checking saved tournament results…</p>
        : current.error ? <p>{current.error}</p>
          : !coverage ? <p>Saved tournament coverage is unavailable for this profile.</p>
            : coverage.total === 0 ? <p>No published tournament matches are saved for this profile.</p>
              : <><p>{number.format(coverage.total)} verified {coverage.total === 1 ? 'match' : 'matches'} from published tournaments</p>
                <span>Latest saved match · {coverage.latestEvent}</span>
                <span>Coverage includes published tournament results only.</span></>}
    </div>
  </section>;
}

function PlayerHistoryRow({ client, row, open, confirmed, busy, refresh, onToggle, onReview, onCancel, onQueue }) {
  const detailId = useId();
  const { label, tone } = playerHistoryStatuses[row.status];
  const canRequest = row.reviewToken && !['queued', 'running', 'retry', 'blocked'].includes(row.captureStatus);
  const hasEvidence = row.status === 'verified';
  const matches = row.verifiedMatches;
  const cached = row.legacyMatches;
  const hasLinkedArchive = row.rankedinId && ['verified', 'unavailable'].includes(row.status);

  return <li className="emr-row">
    <button type="button" className="emr-row-toggle" aria-expanded={open} aria-controls={detailId} disabled={busy} onClick={onToggle}>
      <span className="emr-event-name"><strong>{row.displayName}</strong><small>4M #{row.playerId}{row.rankedinId && ` · RankedIn ${row.rankedinId}`}</small></span>
      <span className="emr-row-status"><span className={`ap-status ap-status--${tone}`}>{!hasEvidence && cached !== null ? 'Legacy cache' : label}</span>
        {row.captureStatus && row.captureStatus !== 'idle' && <span className="ap-status ap-status--neutral">{captureLabels[row.captureStatus]}</span>}
      </span>
      <ChevronDown size={17} aria-hidden="true" />
    </button>
    <div id={detailId} className="emr-detail" hidden={!open}>
      {open && <>
        <div className="emr-detail-context">
          {hasEvidence ? <p>{number.format(matches)} verified {matches === 1 ? 'match' : 'matches'} · Updated <CaptureTime value={row.verifiedAt} /></p>
            : <p>{evidenceNotes[row.unavailableReason || row.status]}</p>}
          {row.captureAt && <span>Last capture <CaptureTime value={row.captureAt} /></span>}
        </div>
        {hasLinkedArchive && <TournamentArchiveCoverage client={client} playerId={row.playerId} rankedinId={row.rankedinId} refresh={refresh} />}
        {cached !== null && <div className="emr-detail-context emr-cached-history">
          <p>{number.format(cached)} cached {cached === 1 ? 'match' : 'matches'}</p>
          {row.legacyPastUpdatedAt && <span>Last past refresh <CaptureTime value={row.legacyPastUpdatedAt} /></span>}
        </div>}
        {row.captureIssue && <p className="emr-warning">{issueLabels[row.captureIssue] || 'The worker recorded a source issue while capturing this history.'}</p>}
        {canRequest && <CaptureAction confirmed={confirmed === 'history'} busy={busy} reviewLabel="Review capture" queueLabel="Queue capture"
          title={`Queue history capture for ${row.displayName}?`} onReview={() => onReview('history')} onCancel={onCancel} onQueue={() => onQueue()}>
          <p>4M will {row.captureStage === 'profile' ? 'check the linked profile' : 'capture the match history'} for RankedIn {row.rankedinId} in the background.</p>
          {hasEvidence && <p>The verified history stays available while the capture runs.</p>}
        </CaptureAction>}
        {hasLinkedArchive && <ParticipationArchive
          key={row.rankedinId} client={client} row={row} refresh={refresh} confirmed={confirmed === 'participation'}
          busy={busy} onReview={() => onReview('participation')} onCancel={onCancel} onQueue={onQueue} />}
      </>}
    </div>
  </li>;
}

export default function PlayerHistoryReview({ client, expectedUserId, scopeId, onClose }) {
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState({ search: '', status: '', page: 1 });
  const [refresh, setRefresh] = useState(0);
  const [response, setResponse] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [confirmed, setConfirmed] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(null);
  const feedbackRef = useRef(null);
  const current = response?.query === query ? response : null;
  const result = current?.result;
  const refreshing = current?.refresh !== refresh;
  const pages = Math.max(1, Math.ceil((result?.total || 0) / playerHistoryPageSize));

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      setResponse({ query, refresh, error: 'Loading timed out. Refresh to try again.' });
    }, 20000);
    loadPlayerHistoryReview({ client, ...query, signal: controller.signal }).then(result => {
      const lastPage = Math.max(1, Math.ceil(result.total / playerHistoryPageSize));
      if (controller.signal.aborted) return;
      if (query.page > lastPage) {
        setQuery({ ...query, page: lastPage });
      } else {
        setResponse({ query, refresh, result });
      }
    }).catch(error => {
      if (!controller.signal.aborted) setResponse({ query, refresh, error: error.message });
    }).finally(() => clearTimeout(timer));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [client, query, refresh]);

  useEffect(() => () => { active.current = null; }, [client, expectedUserId, scopeId]);
  useEffect(() => { if (feedback) feedbackRef.current?.focus(); }, [feedback]);

  function changeQuery(change) {
    setOpenId(null);
    setConfirmed(null);
    setFeedback(null);
    setQuery({ ...query, page: 1, ...change });
  }

  async function queue(row, capture) {
    const action = capture ? 'participation' : 'history';
    if (active.current || refreshing || openId !== row.playerId || confirmed !== action || !result?.rows.includes(row)) return;
    const request = {};
    active.current = request;
    const isCurrent = () => active.current === request;
    setBusy(true);
    setFeedback(null);
    try {
      const requestContext = { client, row, expectedUserId, scopeId, isCurrent };
      const receipt = capture ? await queueReviewedPlayerParticipation({ ...requestContext, capture })
        : await queueReviewedPlayerHistory(requestContext);
      const prioritized = capture?.captureStatus === 'queued' && receipt === 'queued';
      const label = capture ? `${archiveStageLabel(capture.stage)} ${prioritized ? 'prioritized' : archiveReceiptLabels[receipt]}`
        : receiptLabels[receipt];
      if (isCurrent()) setFeedback({ message: `${label} for ${row.displayName}.` });
    } catch (error) {
      if (isCurrent()) setFeedback({ error: true, message: error.message });
    } finally {
      if (isCurrent()) {
        active.current = null;
        setBusy(false);
        setConfirmed(null);
        setRefresh(value => value + 1);
      }
    }
  }

  return <Dialog title="Player history review" kicker="4M Padel · Calendar" className="emr-dialog" busy={busy}
    onClose={() => { if (!active.current) onClose(); }}>
    <div className="emr-body">
      <div className="emr-intro">
        <p>Review a player’s verified match and past-event archives or queue a RankedIn capture.</p>
        <button type="button" className="ap-secondary" disabled={busy || refreshing} onClick={() => {
          setConfirmed(null);
          setFeedback(null);
          setRefresh(value => value + 1);
        }}>
          <RefreshCw size={16} aria-hidden="true" /> Refresh history status
        </button>
      </div>
      {result && <dl className="emr-sources" aria-label="Player history coverage">
        {Object.values(playerHistoryStatuses).map(({ summary, label }) => <div key={summary}>
          <dt>{label}</dt><dd>{number.format(result.summary[summary])}</dd>
        </div>)}
      </dl>}
      {result?.evidence && <>
        <dl className="emr-sources emr-history-metrics" aria-label="Saved match evidence">
          {Object.entries(savedHistoryLabels).map(([key, label]) => <div key={key}>
            <dt>{label}</dt><dd>{number.format(result.evidence[key])}</dd>
          </div>)}
        </dl>
        {result.evidence.lastLegacyPastRefresh && <p>Latest past-match cache refresh <CaptureTime value={result.evidence.lastLegacyPastRefresh} /></p>}
      </>}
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
          confirmed={openId === row.playerId ? confirmed : null} busy={busy || refreshing} refresh={refresh}
          onReview={setConfirmed} onCancel={() => setConfirmed(null)}
          onToggle={() => { setConfirmed(null); setOpenId(openId === row.playerId ? null : row.playerId); }}
          onQueue={capture => queue(row, capture)} />)}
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
