import { useTableSort } from './useTableSort.jsx';
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowRight, Plus } from 'lucide-react';
import { buildTeamLeagueStandingsByPool, getTeamLeagueFixtureResult } from '../../utils/nativeTeamLeagueStandings.js';
import EventPlayerSearch from './EventPlayerSearch.jsx';
import NativeTeamLeagueRegistration from './NativeTeamLeagueRegistration.jsx';
import RecordLoading from './RecordLoading.jsx';
import { useEventOperation } from './useEventOperation.js';
import {
  canMoveTeamLeagueFixture, canReviewLeagueSignup, findTeamLeaguePlayers, leagueFixtureReadiness, leagueRuleFields, leagueScheduleRow, loadFixtureCaptainLineups, loadLeagueRegistration,
  loadNativeTeamLeague, loadNativeTeamLeagueScoreSubmissions, planFixtureSchedule, rebaseLeagueSignupDraft, reviewedFixtureSchedule,
  reviewedLeagueScore, reviewedSetup, reviewedTeamLeagueFixtureMove, reviewNativeTeamLeagueScoreSubmission, saveLeagueRegistration, saveNativeTeamLeague,
} from './nativeTeamLeague.js';
import './NativeTeamLeagueWorkspace.css';

const NativeTeamLeagueParticipation = lazy(() => import('./NativeTeamLeagueParticipation.jsx'));
const statusNames = { draft: 'Private draft', published: 'Published', completed: 'Completed' };
const stages = { setup: 'Teams & rules', signup: 'Player signup', fixtures: 'Fixtures & schedule', results: 'Results & standings' };
const fixtureTime = new Intl.DateTimeFormat('en-ZA', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg',
});
const teamPair = (season, fixture) => [fixture.homeTeamId, fixture.awayTeamId].map(id => season.teams.find(team => team.id === id));

function LeaguePoolFilter({ pools, label, value, onChange }) {
  if (!pools?.length) return null;
  return <label>{label}<select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
    <option value="all">All pools</option>
    {pools.map(pool => <option key={pool.id} value={pool.id}>{pool.name}</option>)}
  </select></label>;
}

function LeaguePoolEditor({ pools, teams, readOnly, update, remove }) {
  return <section className="ap-league-planner ap-league-pools" aria-label="League pools">
    <div className="ap-league-team-picker"><div><h4>League pools</h4><p>{pools.length
      ? 'Assign teams to pools below. Each pool plays its own round robin.'
      : 'Add pools to run separate round robins. Leave this empty to run one round robin.'}</p></div>
      {!readOnly && <button type="button" className="ap-secondary" disabled={pools.length >= 32}
        onClick={() => update([...pools, { id: crypto.randomUUID(), name: '' }])}><Plus size={15} /> Add pool</button>}</div>
    {pools.map((pool, index) => <div className="ap-league-pool-row" key={pool.id}>
      {readOnly ? <strong>{pool.name}</strong> : <label>Pool {index + 1} name<input value={pool.name} maxLength={120}
        onChange={event => update(pools.map(item => item.id === pool.id ? { ...item, name: event.target.value } : item))} /></label>}
      <span>{teams.filter(team => team.poolId === pool.id).length} assigned</span>
      {!readOnly && <button type="button" className="ap-text-button" aria-label={`Remove ${pool.name || `pool ${index + 1}`}`}
        onClick={() => remove(pool.id)}>Remove</button>}
    </div>)}
  </section>;
}

function TeamEditor({ context, team, teams, pools, update }) {
  const [adding, setAdding] = useState(false);
  const assigned = useMemo(() => new Set(teams.flatMap(item => item.players.map(player => player.id))), [teams]);
  const search = useCallback((query, signal) => findTeamLeaguePlayers(context, query, signal, assigned), [context, assigned]);
  function addPlayer(player) {
    if (!player || assigned.has(String(player.id))) return;
    update({ players: [...team.players, { id: String(player.id), name: player.name }] });
    setAdding(false);
  }

  return <div className="ap-league-team-editor">
    <label>Team name<input value={team.name} maxLength={120} onChange={event => update({ name: event.target.value })} /></label>
    <label>Captain<select value={team.captainId ?? ''} disabled={!team.players.length} onChange={event => update({ captainId: event.target.value || null })}>
      <option value="">No captain assigned</option>
      {team.players.map(player => <option key={player.id} value={player.id}>{player.name}</option>)}
    </select></label>
    {pools?.length > 0 && <label>Team pool<select aria-label="Team pool" value={team.poolId ?? ''} onChange={event => update({ poolId: event.target.value || null })}>
      <option value="">Unassigned</option>
      {pools.map((pool, index) => <option key={pool.id} value={pool.id}>{pool.name || `New pool ${index + 1}`}</option>)}
    </select></label>}
    <div className="ap-league-roster"><h4>Roster</h4>
      {team.players.length > 0 ? <ul>{team.players.map(player => <li key={player.id}><span>{player.name}{player.id === team.captainId && <small>Captain</small>}</span>
        <button type="button" className="ap-text-button" aria-label={`Remove ${player.name}`} onClick={() => update({
          players: team.players.filter(other => other.id !== player.id), captainId: team.captainId === player.id ? null : team.captainId,
        })}>Remove</button></li>)}</ul> : <p>No players assigned. Add players here or approve their signup requests.</p>}
      {adding ? <><EventPlayerSearch selected={null} onSelect={addPlayer} search={search} />
        <button type="button" className="ap-text-button" onClick={() => setAdding(false)}>Cancel search</button></>
        : <button type="button" className="ap-secondary" disabled={team.players.length >= 64} onClick={() => setAdding(true)}><Plus size={15} /> Add player</button>}
    </div>
  </div>;
}

function LeagueSetup({ season, context, teams, setTeams, rules, setRules, pools, setPools, openReview, next, nextSignup, dirty, selected, setSelected }) {
  const [error, setError] = useState('');
  const readOnly = season.state !== 'draft' || season.fixtures.length > 0;
  const team = teams.find(item => item.id === selected) || teams[0];
  const poolNames = new Map(pools?.map((pool, index) => [pool.id, pool.name || `New pool ${index + 1}`]));
  const updateTeam = (changes) => {
    setError('');
    setTeams(items => items.map(item => item.id === team.id ? { ...item, ...changes } : item));
  };
  function addTeam() {
    const id = crypto.randomUUID();
    setTeams(items => [...items, { id, name: '', players: [], captainId: null }]);
    setSelected(id);
    setError('');
  }
  function removePool(id) {
    setError('');
    setPools(pools.filter(pool => pool.id !== id));
    setTeams(teams.map(item => item.poolId === id ? { ...item, poolId: null } : item));
  }
  function reviewSetup() {
    try {
      const data = reviewedSetup(teams, rules, pools);
      const reviewedPools = new Map(data.pools?.map(pool => [pool.id, pool.name]));
      setError('');
      openReview({ action: 'save_setup', title: 'Save team setup', confirm: 'Save setup',
        detail: `${data.teams.length} teams · ${data.rules.gamesPerFixture} doubles games per fixture${data.pools?.length ? ` · ${data.pools.length} pools` : ''}`,
        body: <>{data.pools?.length > 0 && <p>{data.pools.map(pool => `${pool.name} (${data.teams.filter(team => team.poolId === pool.id).length})`).join(' · ')}</p>}
          <ul className="ap-league-review-list">{data.teams.map(item => {
          const captain = item.players.find(player => player.id === item.captainId);
          return <li key={item.id}><strong>{item.name}</strong>
            <span>{item.players.length} {item.players.length === 1 ? 'player' : 'players'} · {captain ? `Captain ${captain.name}` : 'No captain assigned'}
              {data.pools?.length > 0 && ` · ${reviewedPools.get(item.poolId) || 'Pool unassigned'}`}</span></li>;
        })}</ul></>, data });
    } catch (problem) { setError(problem.message); }
  }

  return <section className="ap-section ap-league-panel" aria-label="Teams and rules">
    <header><div><h3>Teams and rules</h3><p>{readOnly ? 'Saved rosters and points rules for this league.' : 'Save the team names and points rules to get started. You can assign players and captains before fixtures are generated.'}</p></div>
      {!readOnly && <button type="button" className="ap-secondary" disabled={teams.length >= 64} onClick={addTeam}><Plus size={15} /> Add team</button>}
    </header>
    <div className="ap-league-grid">
      {leagueRuleFields.map(([key, label, min, max]) => <label key={key}>{label}<input type="number" min={min} max={max}
        value={rules[key]} readOnly={readOnly} onChange={event => { setError(''); setRules(current => ({ ...current, [key]: event.target.value })); }} /></label>)}
    </div>
    {pools && (!readOnly || pools.length > 0) && <LeaguePoolEditor pools={pools} teams={teams} readOnly={readOnly}
      update={items => { setError(''); setPools(items); }} remove={removePool} />}
    {team && <div className="ap-league-team-picker">
      <label>Choose team<select value={team.id} onChange={event => setSelected(event.target.value)}>
        {teams.map((item, index) => <option key={item.id} value={item.id}>{item.name || `New team ${index + 1}`}
          {pools?.length > 0 && ` · ${poolNames.get(item.poolId) || 'Pool unassigned'}`}</option>)}
      </select></label>
      {!readOnly && <button className="ap-text-button" type="button" onClick={() => {
        setTeams(items => items.filter(item => item.id !== team.id)); setError('');
      }}>Remove selected team</button>}
    </div>}
    {team && (readOnly ? <ul className="ap-league-roster-read">{team.players.map(player => <li key={player.id}>{player.name}{player.id === team.captainId && <small>Captain</small>}</li>)}</ul>
      : <TeamEditor key={team.id} context={context} team={team} teams={teams} pools={pools} update={updateTeam} />)}
    {!team && <p>No teams have been added.</p>}
    {error && <p role="alert">{error}</p>}
    <footer>{!readOnly && dirty && <button type="button" className="ap-primary" disabled={teams.length < 2} onClick={reviewSetup}>Review team setup</button>}
      {!dirty && season.teams.length >= 2 && <>
        {nextSignup && <button type="button" className="ap-primary" onClick={nextSignup}>Go to player signup <ArrowRight size={15} /></button>}
        <button type="button" className="ap-secondary" onClick={next}>Go to fixtures <ArrowRight size={15} /></button>
      </>}
    </footer>
  </section>;
}

function ScheduleAutofill({ event, season, setRows }) {
  const [input, setInput] = useState({ date: event.start_date || '', time: '', every: '7', minutes: '90', courtNames: '' });
  const [error, setError] = useState('');
  function change(key, value) { setInput(previous => ({ ...previous, [key]: value })); setError(''); }
  function fillSchedule() {
    try { setRows(planFixtureSchedule(season.fixtures, event, input)); }
    catch (problem) { setError(problem.message); }
  }
  return <details className="ap-league-planner"><summary>Auto-fill court times</summary>
    <p>Fill the timetable from your schedule pattern. You can edit each fixture before saving.</p>
    <div className="ap-league-grid">
      <label>First round date<input type="date" value={input.date} onChange={event => change('date', event.target.value)} /></label>
      <label>First start time (SAST)<input type="time" value={input.time} onChange={event => change('time', event.target.value)} /></label>
      <label>Days between rounds<input type="number" min={1} max={365} value={input.every} onChange={event => change('every', event.target.value)} /></label>
      <label>Booking duration (minutes)<input type="number" min={1} max={1440} value={input.minutes} onChange={event => change('minutes', event.target.value)} /></label>
      <label>Court names (comma separated)<input value={input.courtNames} placeholder="Court 1, Court 2" onChange={event => change('courtNames', event.target.value)} /></label>
    </div>
    {error && <p role="alert">{error}</p>}
    <button type="button" className="ap-secondary" onClick={fillSchedule}>Fill draft timetable</button>
  </details>;
}

function LeagueSchedule({ event, season, rows, setRows, dirty, setupDirty, openReview, openFixtureMove, signupBlocker, openSignup, openTeamSetup }) {
  const table = useTableSort([
    ['Fixture', row => teamPair(season, row).map(team => team.name)],
    ...(season.pools?.length ? [['Pool', row => poolNames.get(row.poolId)]] : []),
    ['Starts (SAST)', row => draft ? byFixture.get(row.id).starts : row.startsAt],
    ['Court', row => draft ? byFixture.get(row.id).court : row.court],
    ['Duration (min)', row => draft ? Number(byFixture.get(row.id).duration) || null : row.durationMinutes],
  ]);
  const [chosenRound, setChosenRound] = useState(null);
  const [poolFilter, setPoolFilter] = useState('all');
  const [error, setError] = useState('');
  const pools = season.pools || [];
  const poolNames = new Map(pools.map(pool => [pool.id, pool.name]));
  const visibleFixtures = season.fixtures.filter(fixture => poolFilter === 'all' || fixture.poolId === poolFilter);
  const rounds = Array.from(new Set(visibleFixtures.map(fixture => fixture.round))).sort((a, b) => a - b);
  const round = rounds.includes(chosenRound) ? chosenRound : rounds[0];
  const byFixture = new Map(rows.map(row => [row.id, row]));
  const savedCount = season.fixtures.filter(fixture => fixture.startsAt && fixture.court).length;
  const draft = season.state === 'draft';
  const published = season.state === 'published';
  const courtCount = rows.filter(row => row.starts && row.court.trim()).length;
  const publicationBlocker = event.is_visible === false || (event.registration_access && event.registration_access !== 'public')
    ? 'Make the event visible with public registration access before publishing the league.'
    : event.sanction_status && event.sanction_status !== 'approved' ? 'The event needs approval before publishing the league.'
      : savedCount !== season.fixtures.length ? 'Save a court and start time for every fixture before publishing.' : '';
  const edit = (id, change) => {
    setError('');
    setRows(current => current.map(row => {
      if (row.id !== id) return row;
      const edited = { ...row, ...change };
      if (!Object.hasOwn(change, 'duration') && !edited.duration && edited.starts && edited.court.trim()) edited.duration = '90';
      return edited;
    }));
  };

  function reviewSchedule() {
    try {
      const fixtures = reviewedFixtureSchedule(rows, season, event);
      setError('');
      openReview({ action: 'save_schedule', title: 'Save private schedule', confirm: 'Save schedule',
        detail: `${courtCount} of ${fixtures.length} fixtures have a start time and court. Times are SAST.${pools.length ? ' This review includes all pools.' : ''}`,
        body: <ul className="ap-league-review-list">{fixtures.map((row, index) => <li key={row.id}>
          <strong>{teamPair(season, season.fixtures[index]).map(team => team.name).join(' vs ')}</strong>
          <span>{pools.length > 0 && `${poolNames.get(season.fixtures[index].poolId)} · `}
            {row.startsAt ? `${fixtureTime.format(new Date(row.startsAt))} · ${row.court}${row.durationMinutes ? ` · ${row.durationMinutes} min` : ''}` : 'To be scheduled'}</span></li>)}</ul>, data: { fixtures } });
    } catch (problem) { setError(problem.message); }
  }
  if (!season.fixtures.length) {
    const needsSetup = setupDirty || season.teams.length < 2;
    const readiness = leagueFixtureReadiness(season.teams, pools);
    const poolSizes = pools.map(pool => ({ ...pool, count: season.teams.filter(team => team.poolId === pool.id).length }));
    const smallPools = poolSizes.filter(pool => pool.count < 2);
    const totalFixtures = (pools.length ? poolSizes.map(pool => pool.count) : [season.teams.length])
      .reduce((count, size) => count + size * (size - 1) / 2, 0);
    return <section className="ap-section ap-league-panel" aria-label="Fixtures and schedule">
      <header><div><h3>Fixture readiness</h3>
        <p>{needsSetup ? 'Save the team setup to update fixture readiness.'
          : pools.length ? 'Each pool needs at least two teams, with complete rosters and captains.'
            : readiness.length ? 'Each team needs at least two players and a captain before fixtures can be generated.'
              : 'Generate a private round robin. You can review each pairing and add court times before publishing.'}</p></div></header>
      {signupBlocker && <p>{signupBlocker}</p>}
      {smallPools.length > 0 && <ul className="ap-league-roster-read" aria-label="Pools that need teams">
        {smallPools.map(({ id, name, count }) => <li key={id}>
          <div><strong>{name}</strong><p>Assign {2 - count} more {count === 1 ? 'team' : 'teams'}</p></div>
          <button type="button" className="ap-secondary" onClick={() => openTeamSetup()}>Edit pools</button>
        </li>)}
      </ul>}
      {readiness.length > 0 && <ul className="ap-league-roster-read" aria-label="Teams that need attention">
        {readiness.map(({ team, missingPlayers, missingCaptain, missingPool }) => <li key={team.id}>
          <div><strong>{team.name}</strong><p>{[
            missingPlayers ? `Add ${missingPlayers} ${missingPlayers === 1 ? 'player' : 'players'}` : '',
            missingCaptain ? 'Assign a captain' : '',
            missingPool ? 'Assign a pool' : '',
          ].filter(Boolean).join(' · ')}</p></div>
          <button type="button" className="ap-secondary" aria-label={`Edit ${team.name} roster`} onClick={() => openTeamSetup(team.id)}>Edit roster</button>
        </li>)}
      </ul>}
      <footer>
        <button type="button" className="ap-primary" disabled={needsSetup || readiness.length > 0 || smallPools.length > 0 || Boolean(signupBlocker)} onClick={() => openReview({
          action: 'generate', title: pools.length ? 'Generate pool fixtures' : 'Generate round robin', confirm: 'Generate private fixtures',
          detail: pools.length ? `${totalFixtures} fixtures across ${pools.length} ${pools.length === 1 ? 'pool' : 'pools'}. Each team plays every other team in its pool once.`
            : `${totalFixtures} fixtures. Each team plays every other team once.`,
        })}>Generate fixtures</button>
        {signupBlocker && <button type="button" className="ap-secondary" onClick={openSignup}>Go to player signup <ArrowRight size={15} /></button>}
        {needsSetup && <button type="button" className="ap-secondary" onClick={() => openTeamSetup()}>Go to teams and rules <ArrowRight size={15} /></button>}
      </footer>
    </section>;
  }

  return <section className="ap-section ap-league-panel" aria-label="Fixtures and schedule">
    <header><div><h3>Fixtures and schedule</h3><p>{savedCount} of {season.fixtures.length} fixtures scheduled · SAST</p>
      {pools.length > 0 && <p>All pools share the court schedule.</p>}</div>
      <div className="ap-league-filters">
      <LeaguePoolFilter pools={pools} label="Schedule pool" value={poolFilter} onChange={value => { setPoolFilter(value); setChosenRound(null); }} />
      <label>Round<select value={round} onChange={event => setChosenRound(Number(event.target.value))}>
        {rounds.map(number => <option key={number} value={number}>Round {number}</option>)}
      </select></label>
      </div>
    </header>
    {draft && !rows.some(row => row.starts || row.court.trim()) && <ScheduleAutofill event={event} season={season} setRows={setRows} />}
    <div className="ap-league-table"><table><thead><tr>{table.headers}{published && <th scope="col">Booking</th>}</tr></thead><tbody>
      {table.order(visibleFixtures.filter(fixture => fixture.round === round)).map(fixture => {
        const name = teamPair(season, fixture).map(team => team.name).join(' vs ');
        const row = byFixture.get(fixture.id);
        return <tr key={fixture.id}><th scope="row">{name}</th>
          {pools.length > 0 && <td>{poolNames.get(fixture.poolId)}</td>}
          <td>{draft ? <input aria-label={`${name} start time (SAST)`} type="datetime-local" value={row.starts}
            min={event.start_date ? `${event.start_date}T00:00` : undefined}
            max={event.end_date ? `${event.end_date}T23:59` : undefined}
            onChange={event => edit(fixture.id, { starts: event.target.value })} /> : fixtureTime.format(new Date(fixture.startsAt))}</td>
          <td>{draft ? <input aria-label={`${name} court`} value={row.court} maxLength={120}
            onChange={event => edit(fixture.id, { court: event.target.value })} /> : fixture.court}</td>
          <td>{draft ? <input aria-label={`${name} duration (minutes)`} type="number" min={1} max={1440} value={row.duration}
            disabled={!row.starts && !row.court.trim()} onChange={event => edit(fixture.id, { duration: event.target.value })} />
            : fixture.durationMinutes ?? '—'}</td>
          {published && <td>{canMoveTeamLeagueFixture(season, fixture)
            ? <button type="button" className="ap-secondary" aria-label={`Move fixture for ${name}`} onClick={() => openFixtureMove(fixture)}>Move fixture</button>
            : 'Result recorded'}</td>}</tr>;
      })}
    </tbody></table></div>
    {error && <p role="alert">{error}</p>}
    {draft && <><footer>
      <button type="button" className="ap-secondary" onClick={() => openReview({ action: 'reset', title: 'Reset private fixtures',
        detail: 'Remove the generated fixtures and court times. Your teams and rules will be available to edit.', confirm: 'Reset fixtures', next: 'setup' })}>Reset fixtures</button>
      {dirty && <button type="button" className="ap-text-button" onClick={() => { setRows(season.fixtures.map(leagueScheduleRow)); setError(''); }}>Discard schedule edits</button>}
      <button type="button" className="ap-secondary" disabled={!dirty} onClick={reviewSchedule}>Review schedule</button>
      <button type="button" className="ap-primary" disabled={dirty || Boolean(publicationBlocker)}
        onClick={() => openReview({ action: 'publish', title: 'Publish team league', confirm: 'Publish league', next: 'results',
          detail: `Publish ${season.fixtures.length} scheduled fixtures for this event. Results and standings can be updated as fixtures finish.` })}>Review publication</button>
    </footer>
    {publicationBlocker && <p>{publicationBlocker}</p>}</>}
  </section>;
}

function CaptainScoreReports({ context, season, openScoreReport, refreshLeague, headingRef, poolNames }) {
  const [view, setView] = useState(null);
  const [request, setRequest] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const show = next => {
      if (!controller.signal.aborted) setView({ ...next, context, season, request });
    };
    loadNativeTeamLeagueScoreSubmissions({ ...context, signal: controller.signal }, season)
      .then(reports => show({ reports }))
      .catch(error => show({ error: error.message, revisionChanged: error.cause === 'league-revision' }));
    return () => controller.abort();
  }, [context, season, request]);

  const current = view?.context === context && view.season === season && view.request === request ? view : null;
  if (current?.reports === null) return null;
  const reports = current?.reports || [];

  return <section className="ap-section ap-league-panel" aria-label="Captain score reports">
    <header><div><h3 ref={headingRef} tabIndex={-1}>Captain score reports</h3>
      {reports.length > 0 && <p>{reports.length} {reports.length === 1 ? 'report' : 'reports'} awaiting review</p>}</div>
      <button className="ap-secondary" type="button" disabled={!current}
        onClick={current?.revisionChanged ? refreshLeague : () => setRequest(value => value + 1)}>
        {current?.revisionChanged ? 'Refresh league' : 'Refresh reports'}
      </button>
    </header>
    {!current ? <p role="status">Checking for captain score reports…</p> : current.error ? <p role="alert">{current.error}</p>
      : !reports.length ? <p>No score reports awaiting review.</p> : <ul className="ap-league-roster-read ap-league-score-reports">
        {reports.map(report => {
          const fixture = season.fixtures.find(row => row.id === report.fixtureId);
          const [home, away] = teamPair(season, fixture);
          const reportingTeam = report.teamId === home.id ? home : away;
          const match = `${home.name} vs ${away.name}`;
          const pool = poolNames.get(fixture.poolId);
          return <li key={report.id}><div><strong>{match}</strong>
            <p>{pool && `${pool} · `}Round {fixture.round} · {report.playerName} ({reportingTeam.name})</p></div>
            <button className="ap-secondary" type="button" aria-label={`Review report for ${match} from ${reportingTeam.name}`}
              onClick={() => openScoreReport(report, fixture)}>Review report</button>
          </li>;
        })}
      </ul>}
  </section>;
}

function PoolStandings({ rows }) {
  const table = useTableSort([
    ['Position', 'position'], ['Team', 'teamName'], ['Played', 'played'], ['Won', 'wins'], ['Drawn', 'draws'], ['Lost', 'losses'],
    ['Game difference', 'gameDifference'], ['Set difference', 'setDifference'], ['Points', 'points'],
  ]);
  return <div className="ap-league-table"><table><thead><tr>{table.headers}</tr></thead>
    <tbody>{table.order(rows).map(row => <tr key={row.teamId}><td>{row.position}{row.tied && ' (tied)'}</td><th scope="row">{row.teamName}</th>
      <td>{row.played}</td><td>{row.wins}</td><td>{row.draws}</td><td>{row.losses}</td><td>{row.gameDifference}</td><td>{row.setDifference}</td><td><strong>{row.points}</strong></td></tr>)}</tbody>
  </table></div>;
}

function LeagueResults({ context, season, openScore, openScoreReport, refreshLeague, scoreReportsHeading, openReview, openParticipation }) {
  const fixturesTable = useTableSort([
    ['Fixture', row => teamPair(season, row.fixture).map(team => team.name)],
    ...(season.pools?.length ? [['Pool', row => poolNames.get(row.fixture.poolId)]] : []),
    ['Round', row => row.fixture.round], ['Games', row => row.result && [row.result.homeGames, row.result.awayGames]],
  ]);
  const [filter, setFilter] = useState('unfinished');
  const [round, setRound] = useState('all');
  const [poolFilter, setPoolFilter] = useState('all');
  const pools = season.pools || [];
  const poolNames = new Map(pools.map(pool => [pool.id, pool.name]));
  const standings = season.state === 'draft' ? [] : buildTeamLeagueStandingsByPool(season)
    .filter(group => poolFilter === 'all' || group.poolId === poolFilter);
  const fixtures = season.fixtures.map(fixture => ({ fixture, result: getTeamLeagueFixtureResult(fixture, season.rules) }));
  const scored = fixtures.filter(item => item.result).length;
  const completed = season.state === 'completed';
  const visibleFixtures = fixtures.filter(item => poolFilter === 'all' || item.fixture.poolId === poolFilter);
  const rounds = [...new Set(visibleFixtures.map(item => item.fixture.round))].sort((a, b) => a - b);
  const showing = visibleFixtures.filter(({ fixture, result }) => (round === 'all' || String(fixture.round) === round)
    && (completed || filter === 'all' || (filter === 'unfinished' ? !result : result)));

  if (season.state === 'draft') return <section className="ap-section ap-league-panel"><h3>Results and standings</h3><p>Publish the league before entering fixture results.</p></section>;

  return <div className="ap-league-stage">
    {!completed && <CaptainScoreReports context={context} season={season} openScoreReport={openScoreReport}
      refreshLeague={refreshLeague} headingRef={scoreReportsHeading} poolNames={poolNames} />}
    <section className="ap-section ap-league-panel" aria-label="Fixture results">
      <header><div><h3>Fixture results</h3><p>{visibleFixtures.filter(item => item.result).length} of {visibleFixtures.length} fixtures scored</p></div>
        <div className="ap-league-filters">
          <LeaguePoolFilter pools={pools} label="Results pool" value={poolFilter} onChange={value => { setPoolFilter(value); setRound('all'); }} />
          {!completed && <label>Results filter<select value={filter} onChange={event => setFilter(event.target.value)}>
            <option value="unfinished">Awaiting results</option><option value="scored">Scored</option><option value="all">All fixtures</option>
          </select></label>}
          <label>Results round<select value={round} onChange={event => setRound(event.target.value)}><option value="all">All rounds</option>
            {rounds.map(number => <option key={number} value={number}>Round {number}</option>)}
          </select></label>
          {completed && <button type="button" className="ap-primary" onClick={openParticipation}>Player participation <ArrowRight size={15} /></button>}
        </div>
      </header>
      {showing.length ? <div className="ap-league-table"><table><thead><tr>{fixturesTable.headers}{!completed && <th scope="col">Action</th>}</tr></thead><tbody>
        {fixturesTable.order(showing).map(({ fixture, result }) => <tr key={fixture.id}>
          <th scope="row">{teamPair(season, fixture).map(team => team.name).join(' vs ')}</th>
          {pools.length > 0 && <td>{poolNames.get(fixture.poolId)}</td>}<td>{fixture.round}</td>
          <td>{result ? `${result.homeGames}–${result.awayGames}` : 'Awaiting result'}</td>
          {!completed && <td><button type="button" className="ap-secondary" onClick={() => openScore(fixture)}>{result ? 'Correct result' : 'Enter result'}</button></td>}
        </tr>)}
      </tbody></table></div> : <p>No fixtures match those filters.</p>}
      {!completed && <footer><button className="ap-primary" type="button" disabled={scored !== fixtures.length || !scored}
        onClick={() => openReview({ action: 'complete', title: 'Complete team league', confirm: 'Complete league',
          detail: `All ${scored} fixture results are recorded. Completing the league makes its results and standings final.` })}>Review completion</button></footer>}
    </section>
    <section className="ap-section ap-league-panel" aria-label="League standings"><h3>League standings</h3>
      <p>{season.rules.winPoints} points for a win · {season.rules.drawPoints} for a draw · {season.rules.lossPoints} for a loss</p>
      {standings.map(({ poolId, poolName, rows }) => <section key={poolId || 'league'} aria-label={poolName ? `${poolName} standings` : undefined}>
        {poolName && <h4>{poolName}</h4>}
        <PoolStandings rows={rows} />
      </section>)}
    </section>
  </div>;
}

function CaptainLineupReview({ context, season, fixture, home, away, games, apply }) {
  const [request, setRequest] = useState(0);
  const [view, setView] = useState({ loading: true });
  useEffect(() => {
    const controller = new AbortController();
    loadFixtureCaptainLineups({ ...context, signal: controller.signal }, season, fixture.id)
      .then(lineups => { if (!controller.signal.aborted) setView({ lineups }); })
      .catch(error => { if (!controller.signal.aborted) setView({ error: error.message }); });
    return () => controller.abort();
  }, [context, season, fixture.id, request]);
  function refresh() {
    setView(previous => ({ lineups: previous.lineups, loading: true }));
    setRequest(previous => previous + 1);
  }
  if (view.loading && !view.lineups) return <p role="status">Checking captain lineups…</p>;
  if (!view.lineups && !view.error) return null;

  return <section className="ap-league-game" aria-label="Captain lineups" aria-busy={Boolean(view.loading)}>
    <div className="ap-league-filters"><h3>Captain lineups</h3>
      <button className="ap-secondary" type="button" disabled={view.loading} onClick={refresh}>
        {view.error ? 'Retry captain lineups' : 'Refresh captain lineups'}</button></div>
    {view.loading && <p role="status">Checking captain lineups…</p>}
    {view.error && <p role="alert">{view.error}</p>}
    {view.lineups && <>
      <p>Use a submission to fill that team’s players. Check who played before saving the result.</p>
      <div className="ap-league-grid">{[['home', home], ['away', away]].map(([side, team]) => {
        const proposal = view.lineups[side];
        const key = `${side}PlayerIds`;
        const different = proposal?.pairs.flatMap((pair, index) =>
          games[index][key].some(id => id && !pair.includes(id)) ? [index + 1] : []);
        const matches = proposal?.pairs.every((pair, index) => pair.every(id => games[index][key].includes(id)));
        return <div className="ap-league-side" key={side}>
          <strong>{team.name}</strong>
          {proposal ? <><p aria-live="polite">Submission revision {proposal.revision}</p>
            {different.length > 0 && <p>Different players selected in {different.length === 1 ? 'game' : 'games'} {different.join(', ')}.</p>}
            <details className="ap-league-planner"><summary>View {team.name} submission</summary>
              <ol className="ap-league-review-list">{proposal.pairs.map((pair, index) => <li key={index}>
                <strong>Game {index + 1}</strong><span>{pair.map(id => team.players.find(player => player.id === id).name).join(' & ')}</span>
              </li>)}</ol>
            </details>
            {matches ? <p>Matches selected players.</p> : <button className="ap-secondary" type="button" disabled={view.loading} onClick={() => apply(key, proposal.pairs)}>
              Use {team.name} captain lineup
            </button>}
          </> : <p aria-live="polite">Awaiting captain lineup.</p>}
        </div>;
      })}</div>
    </>}
  </section>;
}

function FixtureMoveDialog({ context, season, moveFixture, onSaved, onClose }) {
  const titleId = useId();
  const [booking, setBooking] = useState(() => leagueScheduleRow(moveFixture));
  const [review, setReview] = useState(null);
  const [validation, setValidation] = useState('');
  const { bindDialog, busy, error, result, close, run } = useEventOperation({
    ...context, session: { user: { id: context.actorId } }, onClose: state => onClose(state.refresh && !result), onSaved,
  });
  const { event } = context;
  const teams = teamPair(season, moveFixture).map(team => team.name).join(' vs ');
  const pool = season.pools?.find(row => row.id === moveFixture.poolId);
  const queued = result?.notifications?.queued;
  const noticeStatus = queued == null ? 'Player notification status is unavailable.'
    : `${queued} player ${queued === 1 ? 'notification' : 'notifications'} queued.`;
  const edit = (field, value) => {
    setValidation('');
    setBooking(row => ({ ...row, [field]: value }));
  };
  const bookingLine = fixture => `${fixtureTime.format(new Date(fixture.startsAt))} SAST · ${fixture.court}${fixture.durationMinutes ? ` · ${fixture.durationMinutes} min` : ''}`;

  function submit(event) {
    event.preventDefault();
    if (review) {
      run(({ isCurrent, onAttempt }) => saveNativeTeamLeague({ ...context, isCurrent }, season.revision,
        'move_fixture', review, onAttempt));
      return;
    }
    try { setReview(reviewedTeamLeagueFixtureMove(booking, season, context.event)); setValidation(''); }
    catch (problem) { setValidation(problem.message); }
  }

  return <dialog ref={bindDialog} className="ap-payment-dialog ap-league-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>{event.event_name}</p><h2 id={titleId}>Move fixture</h2>
      <p>{teams} · {pool && `${pool.name} · `}Round {moveFixture.round}</p></div>
      <button type="button" className="ap-icon-button" aria-label="Close league review" disabled={busy} onClick={close}>×</button>
    </header>
    <form onSubmit={submit}>
      {result ? <p role="status">Fixture moved. The published schedule is updated.<br />{noticeStatus}</p> : <>
        <ul className="ap-league-review-list">
          <li><strong>Current booking</strong><span>{bookingLine(moveFixture)}</span></li>
          {review && <li><strong>New booking</strong><span>{bookingLine(review)}</span></li>}
        </ul>
        {review ? <p>The new booking will appear in the published schedule. Eligible players on both teams can receive a push update for an upcoming public fixture, depending on their notification settings.</p> : <div className="ap-league-grid">
          <label>New start time (SAST)<input type="datetime-local" required value={booking.starts}
            min={event.start_date ? `${event.start_date}T00:00` : undefined}
            max={event.end_date ? `${event.end_date}T23:59` : undefined}
            onChange={event => edit('starts', event.target.value)} /></label>
          <label>Court<input required maxLength={120} value={booking.court} onChange={event => edit('court', event.target.value)} /></label>
          <label>Duration (minutes)<input type="number" required min={1} max={1440} value={booking.duration}
            onChange={event => edit('duration', event.target.value)} /></label>
        </div>}
      </>}
      {(validation || error) && <p role="alert">{error || validation}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{result ? 'Done' : 'Cancel'}</button>
        {review && !result && !error && <button type="button" className="ap-secondary" disabled={busy} onClick={() => setReview(null)}>Edit booking</button>}
        {!result && <button type="submit" className="ap-primary" disabled={busy || Boolean(error)}>
          {busy ? 'Moving fixture…' : review ? 'Confirm fixture move' : 'Review fixture move'}
        </button>}
      </footer>
    </form>
  </dialog>;
}

function ReviewedScoreGames({ games, home, away }) {
  return <ul className="ap-league-review-list">
    {games.map((game, index) => <li key={index}><strong>Game {index + 1} · {game.sets.map(set => set.join('–')).join(', ')}</strong>
      <span>{game.homePlayerIds.map(id => home.players.find(player => player.id === id).name).join(' & ')} vs {game.awayPlayerIds.map(id => away.players.find(player => player.id === id).name).join(' & ')}</span></li>)}
  </ul>;
}

function CaptainScoreReportDialog({ context, season, scoreReport, scoreFixture, onSaved, onClose }) {
  const titleId = useId();
  const [home, away] = teamPair(season, scoreFixture);
  const reportingTeam = scoreReport.teamId === home.id ? home : away;
  const { bindDialog, busy, error, result, close, run } = useEventOperation({
    ...context, session: { user: { id: context.actorId } },
    onClose: state => onClose(state.refresh && !result, Boolean(result)), onSaved: saved => onSaved(saved.season),
  });
  const decide = decision => run(({ isCurrent, onAttempt }) =>
    reviewNativeTeamLeagueScoreSubmission({ ...context, isCurrent }, season, scoreReport, decision, onAttempt));

  return <dialog ref={bindDialog} className="ap-payment-dialog ap-league-dialog ap-league-score-report-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>Captain score report</p><h2 id={titleId}>{home.name} vs {away.name}</h2>
      <p>Round {scoreFixture.round} · Reported by {scoreReport.playerName} ({reportingTeam.name})</p></div>
      <button type="button" className="ap-icon-button" aria-label="Close score report" disabled={busy} onClick={close}>×</button>
    </header>
    <form onSubmit={event => event.preventDefault()}>
      {result ? <p role="status">{result.approved ? 'Fixture result saved.' : 'Score report declined.'}</p> : <>
        <h3>Reported line-ups and scores</h3>
        <p>{home.name} is listed first in each set. Approval records these games and updates the league standings.</p>
        <ReviewedScoreGames games={scoreReport.games} home={home} away={away} />
      </>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{result ? 'Done' : error ? 'Close' : 'Cancel'}</button>
        {!result && !error && <>
          <button type="button" className="ap-secondary" disabled={busy} onClick={() => decide('decline')}>Decline report</button>
          <button type="button" className="ap-primary" disabled={busy} onClick={() => decide('approve')}>{busy ? 'Saving…' : 'Approve result'}</button>
        </>}
      </footer>
    </form>
  </dialog>;
}

function LeagueDialog({ context, season, review, scoreFixture, onSaved, onClose }) {
  const titleId = useId();
  const scores = Boolean(scoreFixture);
  const [home, away] = scores ? teamPair(season, scoreFixture) : [];
  const title = scores ? `${home.name} vs ${away.name}` : review.title;
  const [games, setGames] = useState(() => scores && scoreFixture.games.length === season.rules.gamesPerFixture
    ? scoreFixture.games : Array.from({ length: season.rules.gamesPerFixture }, () => ({ homePlayerIds: ['', ''], awayPlayerIds: ['', ''], sets: [['', ''], ['', '']] })));
  const [reviewed, setReviewed] = useState(null);
  const [validation, setValidation] = useState('');
  const { bindDialog, busy, error, result, close, run } = useEventOperation({
    ...context, session: { user: { id: context.actorId } }, onClose: state => onClose(state.refresh && !result), onSaved,
  });
  const editGame = (index, change) => {
    setValidation('');
    setGames(items => items.map((item, position) => position === index ? { ...item, ...change } : item));
  };
  function submit(event) {
    event.preventDefault();
    if (scores && !reviewed) {
      try { setReviewed(reviewedLeagueScore(games, home, away)); setValidation(''); }
      catch (problem) { setValidation(problem.message); }
      return;
    }
    if (review?.runSignup) {
      run(review.runSignup);
      return;
    }
    run(({ isCurrent, onAttempt }) => saveNativeTeamLeague({ ...context, isCurrent }, season.revision,
      scores ? 'save_result' : review.action, scores ? { fixtureId: scoreFixture.id, games: reviewed } : (review.data || {}), onAttempt));
  }
  return <dialog ref={bindDialog} className="ap-payment-dialog ap-league-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>{context.event.event_name}</p><h2 id={titleId}>{title}</h2>
      {scores && <p>Published fixture · League revision {season.revision}</p>}</div>
      <button type="button" className="ap-icon-button" aria-label="Close league review" disabled={busy} onClick={close}>×</button>
    </header>
    <form onSubmit={submit}>
      {result ? <p role="status">{scores ? 'Fixture result saved.' : review.success || 'Team league updated.'}</p> : scores ? <>
        {reviewed ? <><h3>Review line-ups and scores</h3><ReviewedScoreGames games={reviewed} home={home} away={away} />
        </> : <><CaptainLineupReview context={context} season={season} fixture={scoreFixture} home={home} away={away}
          games={games} apply={(key, pairs) => {
            setValidation('');
            setGames(items => items.map((item, index) => ({ ...item, [key]: [...pairs[index]] })));
          }} />
          <p>Select both players on each side. Enter the home score first in each set.</p>
          {games.map((game, index) => <fieldset className="ap-league-game" key={index}><legend>Game {index + 1}</legend>
            <div className="ap-league-grid">{[['homePlayerIds', home], ['awayPlayerIds', away]].map(([key, team]) => <div className="ap-league-side" key={key}>
              <strong>{team.name}</strong>{[0, 1].map(position => <label key={position}>Player {position + 1}
                <select aria-label={`Game ${index + 1} ${team.name} player ${position + 1}`} value={game[key][position]} onChange={event => editGame(index, {
                  [key]: game[key].map((value, slot) => position === slot ? event.target.value : value),
                })}><option value="">Choose player</option>
                  {team.players.map(player => <option key={player.id} value={player.id} disabled={game[key][1 - position] === player.id}>{player.name}</option>)}
                </select>
              </label>)}</div>)}</div>
            <div className="ap-league-grid">{game.sets.map((set, setIndex) => <div className="ap-league-set" key={setIndex}><span>Set {setIndex + 1}</span>
              {set.map((score, side) => <input key={side} aria-label={`Game ${index + 1} set ${setIndex + 1} ${side ? 'away' : 'home'} score`}
                type="number" min={0} max={32767} value={score} onChange={event => editGame(index, { sets: game.sets.map((previous, current) =>
                  current === setIndex ? previous.map((value, slot) => slot === side ? event.target.value : value) : previous) })} />)}
            </div>)}</div>
            <button className="ap-text-button" type="button" onClick={() => editGame(index, { sets: game.sets.length === 2 ? [...game.sets, ['', '']] : game.sets.slice(0, 2) })}
            >{game.sets.length === 2 ? 'Add deciding set' : 'Remove deciding set'}</button>
          </fieldset>)}
        </>}
      </> : <><p>{review.detail}</p>{review.body}</>}
      {(validation || error) && <p role="alert">{error || validation}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{result ? 'Done' : 'Cancel'}</button>
        {reviewed && !result && !error && <button className="ap-secondary" type="button" disabled={busy} onClick={() => setReviewed(null)}>Edit result</button>}
        {!result && <button type="submit" className="ap-primary" disabled={busy || Boolean(error)}>{busy ? 'Saving…' : scores ? reviewed ? 'Save result' : 'Review result' : review.confirm}</button>}
      </footer>
    </form>
  </dialog>;
}

export default function NativeTeamLeagueWorkspace({ client, session, scopeId, event, initialSeason, onSaved }) {
  const actorId = session?.user?.id;
  const context = useMemo(() => ({ client, actorId, scopeId, event }), [client, actorId, scopeId, event]);
  const [view, setView] = useState(null);
  const [reload, setReload] = useState(0);
  const [panel, setPanel] = useState(null);
  const [selectedTeam, setSelectedTeam] = useState(null);
  const [teams, setTeams] = useState([]), [rules, setRules] = useState({}), [rows, setRows] = useState([]);
  const [pools, setPools] = useState(undefined);
  const [dialog, setDialog] = useState(null);
  const scoreReportsHeading = useRef(null);
  const [participation, setParticipation] = useState(null);
  const [signupView, setSignupView] = useState(null), [signupRefresh, setSignupRefresh] = useState(0);

  const accept = useCallback((season, draft) => {
    setView({ context, season });
    setTeams(draft?.teams ?? season.teams);
    setRules(draft?.rules ?? season.rules);
    setPools(draft?.pools ?? season.pools);
    setRows(season.fixtures.map(leagueScheduleRow));
  }, [context]);
  useEffect(() => {
    if (initialSeason && reload === 0) {
      accept(initialSeason);
      return;
    }
    const controller = new AbortController();
    loadNativeTeamLeague({ ...context, signal: controller.signal }).then(season => {
      if (!controller.signal.aborted) accept(season);
    }).catch(error => {
      if (!controller.signal.aborted) setView({ context, error: error.message });
    });
    return () => controller.abort();
  }, [context, reload, accept, initialSeason]);

  const current = view?.context === context ? view : null;
  const season = current?.season;
  const canReviewSignup = canReviewLeagueSignup(season);
  const seasonRevision = season?.revision;
  const signup = signupView?.context === context && signupView.revision === seasonRevision ? signupView : { loading: true };
  const showSignup = canReviewSignup && signup.supported !== false;
  useEffect(() => {
    if (!canReviewSignup) return;
    const controller = new AbortController();
    const show = next => { if (!controller.signal.aborted) setSignupView({ ...next, context, revision: seasonRevision }); };
    loadLeagueRegistration({ ...context, signal: controller.signal }).then(result => {
      if (result.data && result.data.seasonRevision !== seasonRevision) {
        show({ changed: true, error: 'The saved league changed. Refresh it to review current signup requests.' });
      } else {
        show(result);
      }
    }).catch(error => show({ error: error.message }));
    return () => controller.abort();
  }, [context, canReviewSignup, seasonRevision, signupRefresh]);

  if (!current) return <RecordLoading label="Loading the team league…" />;
  if (current.error) return <section className="ap-section ap-live-loading"><h2>Team league unavailable</h2><p role="alert">{current.error}</p>
    <button className="ap-secondary" type="button" onClick={() => { setView(null); setReload(value => value + 1); }}>Try again</button>
  </section>;
  const defaultPanel = season.state !== 'draft' ? 'results' : season.fixtures.length ? 'fixtures' : 'setup';
  const active = panel && (panel !== 'signup' || showSignup) ? panel : defaultPanel;
  const showParticipation = season.state === 'completed' && participation?.context === context
    && participation.revision === season.revision;
  const setupDirty = teams !== season.teams || rules !== season.rules || pools !== season.pools;
  const scheduleDirty = rows.some((row, index) => {
    const saved = leagueScheduleRow(season.fixtures[index]);
    return row.starts !== saved.starts || row.court !== saved.court || row.duration !== saved.duration;
  });
  const refreshLeague = () => { setView(null); setReload(value => value + 1); };
  const closeReview = (refresh, reviewedScoreReport) => {
    setDialog(null);
    if (refresh && dialog?.review?.runSignup) refreshSignup();
    else if (refresh) refreshLeague();
    else if (reviewedScoreReport) requestAnimationFrame(() => scoreReportsHeading.current?.focus());
  };
  const openReview = review => setDialog({ review, season, context });
  const openScore = scoreFixture => setDialog({ scoreFixture, season, context });
  const openScoreReport = (scoreReport, scoreFixture) => setDialog({ scoreReport, scoreFixture, season, context });
  const openFixtureMove = moveFixture => setDialog({ moveFixture, season, context });
  const refreshSignup = () => {
    setSignupView({ context, revision: seasonRevision, loading: true });
    setSignupRefresh(value => value + 1);
  };

  async function readSignupChanges(isCurrent, receipt, discard = false) {
    const activeContext = { ...context, isCurrent };
    const refreshed = await loadNativeTeamLeague(activeContext);
    const registration = receipt ? { supported: true, data: receipt }
      : canReviewLeagueSignup(refreshed) ? await loadLeagueRegistration(activeContext) : null;
    if (registration?.data && registration.data.seasonRevision !== refreshed.revision) {
      throw new Error('The league changed again. Refresh the saved league before reviewing requests.');
    }
    const draft = discard ? undefined : rebaseLeagueSignupDraft(season, refreshed, teams, rules, pools);
    return { season: refreshed, draft, registration };
  }

  function reviewSignup(action, request) {
    const reversing = action === 'decline' && request?.status === 'approved';
    const title = { open: 'Open league signup', close: 'Close league signup', approve: 'Approve signup', decline: reversing ? 'Reverse approval' : 'Decline signup' }[action];
    const detail = {
      open: 'Players can request a place on a saved team from the event page during the registration window.',
      close: 'Close new requests before generating fixtures. Existing requests still need a decision.',
      approve: request && `Add ${request.name} to the saved ${request.teamName} roster.`,
      decline: request && (reversing ? `Remove ${request.name} from the saved ${request.teamName} roster.`
        : `Decline ${request.name}’s request to join ${request.teamName}.`),
    }[action];
    openReview({ title, confirm: title, detail, success: 'League signup updated.',
      runSignup: async ({ isCurrent, onAttempt }) => {
        const receipt = await saveLeagueRegistration({ ...context, isCurrent }, season, action, request, onAttempt);
        return readSignupChanges(isCurrent, receipt);
      } });
  }

  function reviewSignupRefresh(discard) {
    openReview({ title: 'Refresh saved league', confirm: discard ? 'Discard edits and refresh' : 'Refresh saved league',
      detail: discard ? 'Discard the unsaved changes to team setup and load the current saved league.' : 'Load the saved league and keep compatible unsaved team edits.',
      success: 'Saved league refreshed.', runSignup: ({ isCurrent }) => readSignupChanges(isCurrent, null, discard) });
  }

  const pendingSignup = signup.data?.requests.some(request => request.status === 'pending');
  const nextSignup = showSignup && (!signup.data?.configured || signup.data.open || pendingSignup);
  const signupBlocker = showSignup && season.teams.length >= 2 && (
    signup.loading ? 'Checking signup status before generating fixtures.'
      : signup.error ? 'Check player signup before generating fixtures.'
        : signup.data?.open && pendingSignup ? 'Close signup and review the pending requests before generating fixtures.'
          : signup.data?.open ? 'Close player signup before generating fixtures.'
            : pendingSignup ? 'Review the pending signup requests before generating fixtures.' : '');
  const ActiveDialog = dialog?.scoreReport ? CaptainScoreReportDialog : dialog?.moveFixture ? FixtureMoveDialog : LeagueDialog;

  return <div className="ap-team-league" aria-label="Team league workspace">
    <header className="ap-tab-heading"><div><h2>Team league</h2><p>{statusNames[season.state]}</p></div></header>
    <nav className="ap-league-nav" aria-label="Team league workspaces">{Object.entries(stages).filter(([id]) => id !== 'signup' || showSignup).map(([id, name]) =>
      <button className={active === id ? 'ap-primary' : 'ap-secondary'} key={id} type="button" aria-current={active === id ? 'step' : undefined}
        onClick={() => { setParticipation(null); setPanel(id); }}>{name}</button>)}</nav>
    {active === 'setup' && <LeagueSetup season={season} context={context} teams={teams} setTeams={setTeams} rules={rules} setRules={setRules}
      pools={pools} setPools={setPools}
      selected={selectedTeam} setSelected={setSelectedTeam} openReview={openReview} next={() => setPanel('fixtures')}
      nextSignup={nextSignup ? () => setPanel('signup') : undefined} dirty={setupDirty} />}
    {active === 'signup' && <NativeTeamLeagueRegistration event={event} season={season} teams={teams} signup={signup} setupDirty={setupDirty}
      onSetup={() => setPanel('setup')} onReview={reviewSignup} onRetry={refreshSignup} onRefresh={reviewSignupRefresh} onFixtures={() => setPanel('fixtures')} />}
    {active === 'fixtures' && <LeagueSchedule event={event} season={season} rows={rows} setRows={setRows} dirty={scheduleDirty} setupDirty={setupDirty}
      openReview={openReview} openFixtureMove={openFixtureMove} signupBlocker={signupBlocker} openSignup={() => setPanel('signup')} openTeamSetup={teamId => {
        if (teamId) setSelectedTeam(teamId);
        setPanel('setup');
      }} />}
    {active === 'results' && (showParticipation
      ? <Suspense fallback={<RecordLoading label="Opening player participation…" detail="Loading the completed league report." />}>
        <NativeTeamLeagueParticipation context={context} season={season} onBack={() => setParticipation(null)} />
      </Suspense>
      : <LeagueResults context={context} season={season} openReview={openReview} openScore={openScore}
        openScoreReport={openScoreReport} refreshLeague={refreshLeague} scoreReportsHeading={scoreReportsHeading}
        openParticipation={() => setParticipation({ context, revision: season.revision })} />)}
    {dialog?.context === context && <ActiveDialog {...dialog} onClose={closeReview} onSaved={saved => {
      if (dialog.review?.runSignup) {
        accept(saved.season, saved.draft);
        onSaved?.(saved.season);
        setSignupView({ ...saved.registration, context, revision: saved.season.revision });
      } else {
        accept(saved);
        onSaved?.(saved);
      }
      if (dialog.review?.next) setPanel(dialog.review.next);
    }} />}
  </div>;
}
