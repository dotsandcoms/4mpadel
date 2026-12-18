import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import { localDay } from './tournament/utils/tournament/scheduling.js';

const statuses = { pending: 'Pending review', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn' };

function approveBlocker(request, teams, savedTeams) {
  if (!teams.some(team => team.id === request.teamId)) return 'Restore the requested team in your draft before approving.';
  const other = teams.find(team => team.id !== request.teamId && team.players.some(player => player.id === String(request.playerId)));
  if (other) return `This player is assigned to ${other.name || 'another team'} in your draft. Review that draft placement before approving.`;
  if (savedTeams.find(team => team.id === request.teamId)?.players.length >= 64) return 'The saved team has reached its roster limit.';
  return '';
}

function reversalBlocker(request, teams, savedTeams) {
  const target = savedTeams.find(team => team.id === request.teamId);
  const draft = teams.find(team => team.id === request.teamId);
  if (target?.captainId === String(request.playerId) || draft?.captainId === String(request.playerId)) return 'Reassign or clear the captain before reversing approval.';
  return '';
}

function RequestRows({ rows, teams, season, onReview }) {
  const table = useTableSort([
    ['Player', 'name'], ['Requested team', 'teamName'], ['Status', row => statuses[row.status]], ['Action'],
  ]);
  return <div className="ap-league-table"><RecordTable sort={table}>{table.order(rows).map(request => {
      const needsReview = request.status === 'pending';
      const canReverse = request.status === 'approved';
      const blocker = needsReview ? approveBlocker(request, teams, season.teams) : canReverse ? reversalBlocker(request, teams, season.teams) : '';
      return <tr key={request.id}><th scope="row">{request.name}</th><td>{request.teamName}</td><td>{statuses[request.status]}</td>
        <td>{needsReview && <div className="ap-league-filters">
          <button type="button" className="ap-secondary" disabled={Boolean(blocker)} onClick={() => onReview('approve', request)}>Approve</button>
          <button type="button" className="ap-text-button" onClick={() => onReview('decline', request)}>Decline</button>
        </div>}{canReverse && <button type="button" className="ap-secondary" disabled={Boolean(blocker)}
          onClick={() => onReview('decline', request)}>Reverse approval</button>}
          {blocker && <p>{blocker}</p>}
        </td></tr>;
    })}</RecordTable></div>;
}

export default function NativeTeamLeagueRegistration({ event, season, teams, signup, setupDirty, onSetup, onReview, onRetry, onRefresh, onFixtures }) {
  const saved = signup?.data;
  const requests = saved?.requests || [];
  const pending = requests.filter(request => request.status === 'pending');
  const reviewed = requests.filter(request => request.status !== 'pending');
  const readyToMoveOn = saved && !saved.open && !pending.length && season.teams.length >= 2;
  const now = new Date();
  const lastDay = event.end_date || event.start_date;
  const pastDeadline = event.registration_closes_at && Date.parse(event.registration_closes_at) <= now.getTime();
  const eventEnded = ['closed', 'finished', 'completed'].includes(event.event_status) || (lastDay && lastDay < localDay(now.toISOString()));
  const openBlocker = season.teams.length < 2 ? 'Save at least two teams before opening signup.'
    : event.is_visible === false || (event.registration_access && event.registration_access !== 'public')
      ? 'Make the event visible with public registration access before opening signup.'
      : event.sanction_status && event.sanction_status !== 'approved' ? 'The event needs approval before opening signup.'
        : eventEnded ? 'Check the event’s dates and status before opening signup.'
          : pastDeadline ? 'The event’s registration deadline has passed. Update the deadline to reopen signup.' : '';

  return <section className="ap-section ap-league-panel" aria-label="League player signup">
    <header><div><h3>Player signup</h3><p>{saved?.open ? 'Open for requests during the event’s registration window.'
      : saved?.configured ? 'Closed to new requests. You can still review existing requests.' : 'Players can request to join a team from the event page once signup opens.'}</p></div>
      {saved && <button className="ap-secondary" type="button" onClick={onRetry}>Refresh requests</button>}
    </header>
    {(!signup || signup.loading) && <p role="status">Checking signup and requests…</p>}
    {signup?.error && <>
      <p role="alert">{signup.error}</p>
      <footer>{signup.changed ? <>
        <button className="ap-primary" type="button" onClick={() => onRefresh(false)}>Refresh saved league</button>
        {setupDirty && <button className="ap-secondary" type="button" onClick={() => onRefresh(true)}>Discard unsaved edits and refresh</button>}
      </> : <button className="ap-secondary" type="button" onClick={onRetry}>Retry signup check</button>}</footer>
    </>}
    {signup && !signup.error && !signup.loading && <>
      {openBlocker && !saved?.open && <p>{openBlocker}</p>}
      <footer>{openBlocker && !saved?.open && season.teams.length < 2
        ? <button type="button" className="ap-secondary" onClick={onSetup}>Go to teams and rules</button>
        : <button type="button" className={readyToMoveOn && saved.configured ? 'ap-secondary' : 'ap-primary'}
          disabled={!saved || (!saved.open && Boolean(openBlocker))} onClick={() => onReview(saved.open ? 'close' : 'open')}>
          {saved?.open ? 'Close league signup' : 'Open league signup'}</button>}
        {readyToMoveOn && <button type="button" className={saved.configured ? 'ap-primary' : 'ap-secondary'} onClick={onFixtures}>
          {saved.configured ? 'Go to fixture readiness' : 'Skip signup and check fixtures'}</button>}
      </footer>
      {saved && <>{pending.length ? <RequestRows rows={pending} {...{ teams, season, onReview }} /> : <p>No pending signup requests.</p>}
        {reviewed.length > 0 && <details className="ap-league-planner"><summary>Reviewed requests ({reviewed.length})</summary>{<RequestRows rows={reviewed} {...{ teams, season, onReview }} />}</details>}
      </>}
    </>}
  </section>;
}
