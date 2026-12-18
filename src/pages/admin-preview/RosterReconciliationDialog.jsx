import PendingTabCount from './PendingTabCount.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { Dialog } from './PlayersWorkspace';
import RecordLoading from './RecordLoading.jsx';
import RosterGuestReview from './RosterGuestReview.jsx';
import SavedRosterGuestLinks from './SavedRosterGuestLinks.jsx';
import { loadRosterReconciliation, rosterClassLabels, rosterSourceIssueLabels, rosterTeamLabels } from './calendarRosterReconciliation.js';
import './RosterReconciliationDialog.css';

const checkedDate = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const number = new Intl.NumberFormat('en-ZA');
const metrics = { providerTeams: 'RankedIn entries', matched: 'Matched pairs', needsReview: 'Need review', localOnly: '4M-only pairs' };

function TeamComparison({ team, reviewed, onReviewGuest }) {
  const matched = team.status === 'matched';
  const players = team.players.map(player => player.name || player.providerId || 'Player identity missing');
  if (players.length === 1) players.push('Partner missing');
  return <li className="rr-team">
    <span><strong>{players.join(' / ') || 'Player identities missing'}</strong>
      {team.entryId && <small>RankedIn entry #{team.entryId}</small>}
      {team.identityEvidence === 'profile' && <small>RankedIn profiles checked</small>}
    </span>
    <div className="rr-team-actions">
      <span className={`ap-status ap-status--${matched || reviewed ? 'positive' : 'warning'}`}>
        {reviewed ? 'Guest link recorded' : rosterSourceIssueLabels[team.sourceIssue] || rosterTeamLabels[team.status]}
      </span>
      {team.guestReviewAvailable && <button type="button" className="ap-secondary"
        onClick={event => onReviewGuest(event.currentTarget)}>Review RankedIn guest</button>}
    </div>
  </li>;
}

const guestKey = (classId, entryId) => `${classId}:${entryId}`;

function DivisionComparison({ division, filter, initiallyOpen, guestLinks, openGuest }) {
  const mapped = division.status === 'mapped';
  const teams = filter === 'review' ? division.teams.filter(team => team.status !== 'matched') : division.teams;
  if (filter === 'review' && mapped && teams.length === 0) return null;
  return <details className="rr-division" open={initiallyOpen}>
    <summary>
      <span><strong>{division.name}</strong>
        <small>RankedIn class #{division.classId}{division.divisionName && ` · 4M ${division.divisionName}`}</small>
      </span>
      <span className={`ap-status ap-status--${mapped ? 'positive' : 'warning'}`}>{rosterClassLabels[division.status]}</span>
      <ChevronDown size={16} aria-hidden="true" />
    </summary>
    {teams.length > 0 ? <ul className="rr-teams">{teams.map((team, index) =>
      <TeamComparison key={`${team.entryId || 'entry'}:${index}`} team={team} reviewed={guestLinks[guestKey(division.classId, team.entryId)]}
        onReviewGuest={trigger => openGuest({ classId: division.classId, entryId: team.entryId }, trigger)} />)}</ul> : <p>RankedIn returned an empty roster for this class.</p>}
  </details>;
}

export default function RosterReconciliationDialog({ client, event, session, scopeId, eventManagerHref, onPrepareDivisions, onReviewHandover, onClose }) {
  const expectedUserId = session?.user?.id;
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState(null);
  const [filter, setFilter] = useState(null);
  const [guest, setGuest] = useState(null);
  const [guestBusy, setGuestBusy] = useState(false);
  const [guestLinks, setGuestLinks] = useState({});
  const [savedOpen, setSavedOpen] = useState(false);
  const guestTrigger = useRef(null);
  const savedTrigger = useRef(null);
  const current = response?.revision === revision && response.event === event ? response : null;
  const { report, error } = current || {};

  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    const show = value => { if (isCurrent()) setResponse({ ...value, revision, event }); };
    const timer = setTimeout(() => {
      show({ error: 'The roster comparison timed out. Try again.' });
      controller.abort();
    }, 27_000);
    loadRosterReconciliation({ client, event, expectedUserId, scopeId, signal: controller.signal, isCurrent })
      .then(report => show({ report })).catch(error => show({ error: error.message }))
      .finally(() => clearTimeout(timer));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [client, event, expectedUserId, scopeId, revision]);

  const hasIssues = report?.summary.needsReview > 0 || report?.classes.some(division => division.status !== 'mapped');
  const selected = filter || (hasIssues ? 'review' : 'all');
  const divisions = report?.classes.filter(division => selected === 'all' || division.status !== 'mapped'
    || division.teams.some(team => team.status !== 'matched'));

  function openGuest(target, trigger) {
    guestTrigger.current = trigger;
    setGuest(target);
  }

  function closeGuest() {
    if (guestBusy) return;
    setGuest(null);
    if (!savedOpen) requestAnimationFrame(() => guestTrigger.current?.focus());
  }

  function closeSavedLinks() {
    setSavedOpen(false);
    requestAnimationFrame(() => savedTrigger.current?.focus());
  }

  const rememberGuest = useCallback(review => {
    setGuestLinks(previous => ({ ...previous, [guestKey(review.classId, review.entryId)]: review.state === 'linked' }));
  }, []);

  return <Dialog title={guest ? 'Review RankedIn guest' : savedOpen ? 'Recorded guest links' : 'Compare RankedIn roster'} kicker={event.event_name}
    className="rr-dialog" tour={!guest && !savedOpen && report && 'Roster review'} busy={guestBusy} onClose={guest ? closeGuest : savedOpen ? closeSavedLinks : onClose}>
    <div className="rr-body" hidden={Boolean(guest || savedOpen)}>
      {!current && <RecordLoading label="Comparing RankedIn and 4M entries…" detail="Checking division links and registered doubles partners." />}
      {error && <p role="alert">{error}</p>}
      {report && <>
        <div className="rr-source">
          <p>RankedIn #{report.providerId} · Checked <time dateTime={report.checkedAt}>{checkedDate.format(new Date(report.checkedAt))} SAST</time></p>
          <span className={`ap-status ap-status--${report.sourceCoverage.state === 'verified' ? 'positive' : 'warning'}`}>
            {report.sourceCoverage.state === 'verified' ? 'Source coverage verified' : 'Limited source coverage'}
          </span>
        </div>
        {report.sourceCoverage.state === 'limited' && <p className="rr-coverage-note">
          RankedIn class feeds provided {number.format(report.sourceCoverage.knownPeople)} identified players{report.sourceCoverage.reportedPeople !== null
            && ` across ${number.format(report.sourceCoverage.reportedPeople)} reported players`}. Check roster gaps before moving the event.
        </p>}
        {report.sourceCoverage.recoveredPeople > 0 && <p className="rr-coverage-note">
          Verified {number.format(report.sourceCoverage.recoveredPeople)} additional {report.sourceCoverage.recoveredPeople === 1 ? 'identity' : 'identities'} from RankedIn profiles.
        </p>}
        <dl className="rr-metrics" aria-label="Roster totals">
          {Object.entries(metrics).map(([key, label]) => <div key={key}><dt>{label}</dt>
            <dd>{report.summary[key] === null ? 'Unverified' : number.format(report.summary[key])}</dd>
          </div>)}
        </dl>
        <nav className="pp-tabs rr-filters" aria-label="Roster comparison filter">
          <button type="button" data-tour-tab="Needs review" aria-current={selected === 'review' ? 'page' : undefined} onClick={() => setFilter('review')}>Needs review <PendingTabCount count={report.summary.needsReview} description="" /></button>
          <button type="button" data-tour-tab="All entries" aria-current={selected === 'all' ? 'page' : undefined} onClick={() => setFilter('all')}>All entries</button>
        </nav>
        {divisions.length ? divisions.map((division, index) => <DivisionComparison key={`${selected}:${division.classId}`}
          division={division} filter={selected} initiallyOpen={index === 0} guestLinks={guestLinks} openGuest={openGuest} />)
          : <p role="status">{selected === 'review' ? 'The returned entries have no pair or division issues.' : 'RankedIn returned no classes.'}</p>}
      </>}
    </div>
    {guest && <RosterGuestReview client={client} event={event} target={guest} expectedUserId={expectedUserId} scopeId={scopeId}
      eventManagerHref={eventManagerHref} backLabel={savedOpen ? 'Back to recorded links' : 'Back to comparison'}
      onBack={closeGuest} onBusyChange={setGuestBusy} onReviewed={rememberGuest} />}
    {!guest && savedOpen && <SavedRosterGuestLinks client={client} event={event} expectedUserId={expectedUserId} scopeId={scopeId}
      onReview={setGuest} onBack={closeSavedLinks} />}
    {!guest && !savedOpen && <footer className="rr-footer">
      {eventManagerHref && <Link className="ap-secondary" to={`${eventManagerHref}&tab=teams`}>Open 4M teams</Link>}
      {eventManagerHref && <Link className="ap-secondary" to={`${eventManagerHref}&tab=statement`}>Check payments</Link>}
      <button type="button" className="ap-secondary" ref={savedTrigger} onClick={() => setSavedOpen(true)}>Recorded guest links</button>
      <button type="button" className="ap-secondary rr-refresh" disabled={!current} onClick={() => { setGuestLinks({}); setRevision(value => value + 1); }}>
        <RefreshCw size={15} aria-hidden="true" /> Compare again
      </button>
      {onPrepareDivisions && report?.classes.some(division => division.status !== 'mapped')
        && <button type="button" className="ap-secondary" onClick={onPrepareDivisions}>Prepare 4M divisions</button>}
      {onReviewHandover && <button type="button" className="ap-primary" onClick={onReviewHandover}>Check handover</button>}
    </footer>}
  </Dialog>;
}
