import { useEffect, useId, useState } from 'react';
import SearchableDropdown from '../../components/SearchableDropdown';
import { publishedNativeDrawUrl } from './publicNativeDrawLink.js';
import { canEnableSilverPlate, prepareLinkedPlate } from './nativeLinkedPlate.js';
import { organisationDrawScope } from './nativeOrganisationDraw.js';
import { canCompleteNativeDraw, nativeCompletionReview } from './nativeDrawLifecycle.js';
import { canReviewNativeRanking, reviewedAwardDetails } from './nativeDrawRanking.js';
import NativeDrawRankingReview, { NativeDrawAwardReceiptReview, NativeDrawAwardsSaved } from './NativeDrawRankingReview.jsx';
import NativeDrawPlayPlan, { NativeDrawPlayPlanReview } from './NativeDrawPlayPlan.jsx';
import NativeDrawCourtSetup, { NativeDrawCourtReview } from './NativeDrawCourtSetup.jsx';
import NativeMatchResult, { NativeMatchResultReview } from './NativeMatchResult.jsx';
import { useEventOperation } from './useEventOperation.js';
import {
  canReadAssignedNativeDraw, canReadPublishedNativeDraw, canReopenNativeDraw, canScheduleNativeDraw, canScoreNativeDraw, canScoreNativeMatch,
  canUpdateNativeMatches, hasNativeMatchResult, listNativeDrawOperations, loadNativeDrawOperations,
  saveNativeDrawOperation, saveNativeDrawRanking, saveNativeEventCalendarPlan, validNativeLiveMatch,
} from './nativeDrawOperations.js';
import './EventPaymentDialog.css';

const planActions = ['play-days', 'remove-day', 'division-plan', 'automatic-courts'];
const visibleDraw = (draw, platform, assigned) => assigned ? canReadAssignedNativeDraw(draw)
  : platform ? draw.status !== 'archived' : canReadPublishedNativeDraw(draw);
const blankAnnouncement = { scope: 'draw', title: '', message: '', pinned: false };
const drawLabel = draw => {
  const kind = { main: 'Main draw', silver: 'Silver plate', bronze: 'Bronze plate' }[draw.draw_kind] || 'Draw';
  return (draw.tournament_divisions?.name || 'Division') + ' · ' + kind + ' · ' + draw.status;
};

export default function NativeDrawOperationsDialog({ client, session, scopeId, event, divisions, onClose, assigned = false }) {
  const title = useId();
  const userId = session?.user?.id;
  const platform = scopeId === 'all' && !assigned;
  const canManagePlates = !assigned && (platform || Boolean(organisationDrawScope(scopeId)));
  const { bindDialog, busy, error, result, close, run } = useEventOperation({ client, event, session, scopeId, onClose });
  const [eventDraws, setEventDraws] = useState(null);
  const draws = eventDraws?.filter(draw => visibleDraw(draw, platform, assigned));
  const [drawId, setDrawId] = useState('');
  const [stored, setStored] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [matchId, setMatchId] = useState('');
  const [form, setForm] = useState(blankAnnouncement);
  const [review, setReview] = useState(null);
  const [courtReview, setCourtReview] = useState(null);
  const [calendarReview, setCalendarReview] = useState(null);
  const [rankingOpen, setRankingOpen] = useState(false);
  const [rankingOverrides, setRankingOverrides] = useState({});
  const [rankingStale, setRankingStale] = useState('');
  const [scoreDraft, setScoreDraft] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    listNativeDrawOperations({ client, event, expectedUserId: userId, scopeId, assigned, signal: controller.signal, isCurrent: () => !controller.signal.aborted })
      .then(rows => {
        if (controller.signal.aborted) return;
        setEventDraws(rows);
        setDrawId(rows.find(draw => visibleDraw(draw, platform, assigned))?.id || '');
      })
      .catch(issue => { if (!controller.signal.aborted) setLoadError(issue.message); });
    return () => controller.abort();
  }, [client, event, scopeId, userId, assigned, platform]);

  useEffect(() => {
    if (!drawId) return;
    const controller = new AbortController();
    loadNativeDrawOperations({ client, event, drawId, expectedUserId: userId, scopeId, assigned, signal: controller.signal, isCurrent: () => !controller.signal.aborted })
      .then(snapshot => { if (!controller.signal.aborted) setStored(snapshot); })
      .catch(issue => { if (!controller.signal.aborted) setLoadError(issue.message); });
    return () => controller.abort();
  }, [client, event, drawId, scopeId, userId, assigned]);

  const selected = stored?.draw.id === drawId ? stored : null;
  const match = selected?.matches.find(row => row.id === matchId);
  const groupResultLocked = match?.stage === 'group' && hasNativeMatchResult(match)
    && selected.matches.some(row => row.stage === 'knockout');
  const publicDrawUrl = selected && publishedNativeDrawUrl(event, [selected.draw], divisions);
  const candidate = selected && prepareLinkedPlate(selected.draw, selected.matches, selected.entries);
  const plateName = candidate?.kind === 'silver' ? 'Silver plate' : 'Bronze plate';
  const plate = candidate && !eventDraws?.some(draw => draw.division_id === selected.draw.division_id && draw.draw_kind === candidate.kind) ? candidate : null;
  const enableSilver = selected && eventDraws && canEnableSilverPlate(selected.draw, selected.matches, eventDraws);
  const updateForm = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const changeDraw = id => {
    setDrawId(id);
    setMatchId('');
    setScoreDraft(null);
    setCourtReview(null);
    setRankingOpen(false);
    setRankingOverrides({});
    setRankingStale('');
    setStored(null);
    setLoadError('');
  };
  const confirm = formEvent => {
    formEvent.preventDefault();
    if (!review || (assigned && !['match-result', 'schedule'].includes(review.type))) return;
    if (planActions.includes(review.type)) {
      run(checks => saveNativeEventCalendarPlan({ client, event, operation: review, expectedUserId: userId, scopeId, ...checks }));
      return;
    }
    if (!selected) return;
    if (review.type === 'rank') {
      if (rankingStale) return;
      run(checks => saveNativeDrawRanking({
        client, event, draw: selected.draw, operation: review, expectedUserId: userId, scopeId, ...checks,
      }, setRankingStale));
      return;
    }
    run(checks => saveNativeDrawOperation({
      client, event, draw: selected.draw, operation: review, expectedUserId: userId, scopeId, assigned, ...checks,
    }));
  };
  const changeMatch = id => {
    setMatchId(id);
    setCourtReview(null);
    setScoreDraft(null);
  };
  const back = () => {
    if (review.type === 'rank' && rankingStale) {
      setRankingOverrides({});
      setRankingStale('');
    }
    if (review.type === 'schedule') setCourtReview(review);
    if (planActions.includes(review.type)) setCalendarReview(review.type === 'automatic-courts' ? null : review);
    if (review.type === 'match-result') setScoreDraft({ draft: review.draft });
    setReview(null);
  };
  const reviewMatch = (type, heading) => setReview({ type, match, heading, summary: match.label });
  const matchLive = match?.status === 'in_progress';
  const announcementScope = { event: 'Whole event', division: 'This division', draw: 'This draw only' };

  return <dialog ref={bindDialog} className="ap-payment-dialog" aria-labelledby={title} onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>{event.event_name}</p><h2 id={title}>{assigned ? 'Manage matches' : 'Native draw operations'}</h2></div><button type="button" className="ap-icon-button" disabled={busy} aria-label={assigned ? 'Close match management' : 'Close native draw operations'} onClick={close}>×</button></header>
    <form onSubmit={confirm}>
      {result ? result.type === 'rank' ? <NativeDrawAwardsSaved receipt={result} /> : <p role="status">{result}</p> : review ? <>
        <h3>{review.heading}</h3><p>{review.summary}</p>
        {planActions.includes(review.type) && <NativeDrawPlayPlanReview action={review} />}
        {review.type === 'enable-silver' && <p className="ap-payment-live-note">Confirmation enables Silver for this main draw. When the opening results are complete, use Create Silver plate to review and publish the new bracket.</p>}
        {review.type === 'plate' && <><p role="status">The new plate will be published after confirmation.</p><ul>{review.plate.teams.map((team, index) => <li key={index}>{team}</li>)}</ul></>}
        {review.type === 'match-result' && <NativeMatchResultReview action={review} entries={selected?.entries || []} />}
        {review.type === 'rank' && <NativeDrawAwardReceiptReview rows={reviewedAwardDetails(review.proposal.rows)} />}
        {review.type === 'complete' && <p className="ap-payment-live-note">Complete this draw to confirm final placements and restrict changes to recorded scores.</p>}
        {review.type === 'schedule' && <NativeDrawCourtReview plan={review.plan} />}
        {review.type === 'reopen' && <p className="ap-payment-live-note">The draw returns to a draft and stays private until it is published again. Recorded play can prevent reopening.</p>}
        {review.type === 'announce' && <p className="ap-payment-live-note">{announcementScope[review.scope]}{review.pinned ? ' · Pinned announcement' : ''}. Confirming publishes this message on the public draw.</p>}
        {(error || rankingStale) && <p role="alert">{error || rankingStale}</p>}
      </> : <>
        {loadError && <p role="alert">{loadError}</p>}
        {!loadError && !draws && <p role="status">Loading event draws…</p>}
        {platform && draws && <NativeDrawPlayPlan client={client} event={event} session={session} scopeId={scopeId}
          activeDivisionId={selected?.draw.division_id} allowAuto={draws.length > 0} previous={calendarReview} onReview={setReview} />}
        {draws?.length === 0 && <p>{platform
          ? 'Save a draw in Tournament Manager to manage live matches and announcements.'
          : 'There are no active published draws to manage.'}</p>}
        {draws?.length > 0 && <label>Draw<SearchableDropdown value={drawId} onChange={event => changeDraw(event.target.value)}>
          {draws.map(draw => <option key={draw.id} value={draw.id}>{drawLabel(draw)}</option>)}
        </SearchableDropdown></label>}
        {drawId && !selected && !loadError && <p role="status">Loading draw matches…</p>}
        {selected && <>
          {publicDrawUrl && <a className="ap-secondary" href={publicDrawUrl} target="_blank" rel="noreferrer">View public draw</a>}
          {platform && canReopenNativeDraw(selected.draw) && <button type="button" className="ap-secondary" onClick={() => setReview({ type: 'reopen', heading: 'Reopen draw for corrections', summary: drawLabel(selected.draw) })}>Reopen draw for corrections</button>}
          {(canUpdateNativeMatches(selected.draw) || canScoreNativeDraw(selected.draw) || platform && canScheduleNativeDraw(selected.draw)) && selected.matches.length > 0 && <>
            <label>Match<SearchableDropdown value={matchId} onChange={event => changeMatch(event.target.value)}><option value="">Choose a match</option>
              {selected.matches.map(row => <option key={row.id} value={row.id}>{row.round_label} · {row.label}{row.is_featured ? ' · Featured' : ''}</option>)}
            </SearchableDropdown></label>
            {!assigned && canUpdateNativeMatches(selected.draw) && match && <div className="ap-modal-actions">
              {validNativeLiveMatch(match) && <button type="button" className="ap-secondary" onClick={() => reviewMatch('live', matchLive ? 'Clear live status' : 'Mark match live')}>{matchLive ? 'Clear live status' : 'Mark match live'}</button>}
              {selected.featuredAvailable && <button type="button" className="ap-secondary" onClick={() => reviewMatch('feature', match.is_featured ? 'Remove featured match' : 'Feature match')}>{match.is_featured ? 'Remove featured match' : 'Feature match'}</button>}
            </div>}
            {groupResultLocked && <p>Group results are locked after elimination is created.</p>}
            {!groupResultLocked && canScoreNativeMatch(selected.draw, match) && (scoreDraft
              ? <NativeMatchResult draw={selected.draw} match={match} entries={selected.entries} previous={scoreDraft.draft}
                onCancel={() => setScoreDraft(null)} onReview={setReview} />
              : <button type="button" className="ap-secondary" onClick={() => setScoreDraft({})}>
                {hasNativeMatchResult(match) ? 'Correct result' : 'Enter result'}
              </button>)}
            {!assigned && canUpdateNativeMatches(selected.draw) && !selected.featuredAvailable && <p>Featured-match controls are unavailable on this connection.</p>}
          </>}
          {canManagePlates && enableSilver && <button type="button" className="ap-secondary" onClick={() => setReview({
            type: 'enable-silver', heading: 'Enable Silver plate', summary: drawLabel(selected.draw),
          })}>Enable Silver plate</button>}
          {canManagePlates && plate && (plate.issue ? <p>{plateName} · {plate.issue}</p> : <button type="button" className="ap-secondary" onClick={() => setReview({
            type: 'plate', plate, heading: 'Create ' + plateName, summary: plate.teams.length + ' teams from the source draw’s opening round.',
          })}>Create {plateName}</button>)}
          {!assigned && canCompleteNativeDraw(selected.draw, selected.matches) && <button type="button" className="ap-secondary" onClick={() => setReview({
            type: 'complete', matches: nativeCompletionReview(selected.matches), heading: 'Review draw completion', summary: drawLabel(selected.draw),
          })}>Mark draw complete</button>}
          {platform && canReviewNativeRanking(selected.draw) && (rankingOpen ? <NativeDrawRankingReview
            client={client} event={event} draw={selected.draw} session={session} scopeId={scopeId}
            overrides={rankingOverrides} setOverrides={setRankingOverrides} onReview={setReview}
          /> : <button type="button" className="ap-secondary" onClick={() => setRankingOpen(true)}>Review ranking points</button>)}
          {selected.courtSetupAvailable && <NativeDrawCourtSetup key={drawId + ':' + matchId} match={match} snapshot={selected}
            previousReview={courtReview} onReview={setReview} allowBulk={platform} />}
          {selected.courtSetupUnavailable && <p role="status">Match timing is unavailable on this connection.</p>}
          {platform && (selected.announcements ? <section className="ap-draw-announcements">
            <h3>Public announcements</h3>
            {selected.announcements.length > 0 && <ul>{selected.announcements.map(item => <li key={item.id}>
              <strong>{item.title || item.message}</strong>{item.title && <p>{item.message}</p>}
              <button type="button" className="ap-text-button" onClick={() => setReview({ type: 'remove-announcement', announcement: item, heading: 'Remove public announcement', summary: item.message })}>Remove announcement</button>
            </li>)}</ul>}
            <label>Audience<SearchableDropdown value={form.scope} onChange={event => updateForm('scope', event.target.value)}>
              {Object.entries(announcementScope).map(([scope, label]) => <option key={scope} value={scope}>{label}</option>)}
            </SearchableDropdown></label>
            <label>Announcement title<input value={form.title} onChange={event => updateForm('title', event.target.value)} /></label>
            <label>Announcement message<textarea value={form.message} onChange={event => updateForm('message', event.target.value)} /></label>
            <label className="ap-draw-pinned"><input type="checkbox" checked={form.pinned} onChange={event => updateForm('pinned', event.target.checked)} />Pin announcement</label>
            <button type="button" className="ap-secondary" disabled={!form.message.trim()} onClick={() => setReview({ ...form, type: 'announce', heading: form.title.trim() || 'Review public announcement', summary: form.message.trim() })}>Review announcement</button>
          </section> : <p>Public announcements are unavailable on this connection.</p>)}
        </>}
      </>}
      <footer>
        {review && !result && <button type="button" className="ap-secondary" disabled={busy || Boolean(error)} onClick={back}>{rankingStale ? 'Reload points review' : 'Back'}</button>}
        <button type="button" className="ap-secondary" onClick={close} disabled={busy}>{result ? 'Done' : 'Close'}</button>
        {review && !result && <button type="submit" className="ap-primary" disabled={busy || Boolean(error || rankingStale)}>{busy ? 'Saving…' : review.type === 'rank' ? 'Award ranking points' : 'Confirm draw action'}</button>}
      </footer>
    </form>
  </dialog>;
}
