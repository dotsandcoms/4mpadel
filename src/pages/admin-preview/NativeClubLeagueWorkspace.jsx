import { useTableSort } from './useTableSort.jsx';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowRight, Plus } from 'lucide-react';
import EventPlayerSearch from './EventPlayerSearch.jsx';
import NativeClubLeagueFees from './NativeClubLeagueFees.jsx';
import NativeClubLeagueRegistration from './NativeClubLeagueRegistration.jsx';
import { findTeamLeaguePlayers, leagueScheduleRow } from './nativeTeamLeague.js';
import { bookClubTimeProposal, clubRequestName, clubSignupBlocker, fillClubBookings, loadClubRegistration, loadClubScoreSubmissions, loadClubTimeProposals,
  refreshClubRegistration, reviewClubBookings, reviewClubProposedBooking, reviewClubScore,
  reviewClubScoreSubmission, reviewClubSetup, saveClubLeague, saveClubRegistration } from './nativeClubLeague.js';
import { useEventOperation } from './useEventOperation.js';
import './NativeTeamLeagueWorkspace.css';
import './NativeClubLeagueWorkspace.css';

const titles = { setup: 'Pools & players', registration: 'Registration', fixtures: 'Fixtures & schedule', results: 'Results & standings' };
const statusNames = { draft: 'Private draft', published: 'Published', completed: 'Completed' };
const southAfricaTime = new Intl.DateTimeFormat('en-ZA', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg',
});
const fixturesOf = round => round.pools.flatMap(pool => pool.fixtures);
const fixtureDetailsFor = round => new Map(round.pools.flatMap(pool => {
  const names = new Map(pool.entries.map(entry => [entry.id, entry.name]));
  return pool.fixtures.map(fixture => [fixture.id, {
    match: `${names.get(fixture.homeId)} vs ${names.get(fixture.awayId)}`, pool: pool.name,
  }]);
}));
const roundDefaults = { number: 1, state: 'draft', pools: [] };
const panelFor = (season, action) => {
  if (action === 'save_setup') return 'fixtures';
  const round = season.rounds.at(-1);
  return round && (round.state !== 'draft' ? 'results' : fixturesOf(round).length ? 'fixtures' : 'setup') || 'setup';
};
const resetRows = season => season.rounds.length ? fixturesOf(season.rounds.at(-1)).map(leagueScheduleRow) : [];
const firstEntrySize = season => season.rounds.at(-1)?.pools.find(pool => pool.entries.length)?.entries[0].players.length ?? 2;

function PoolSelector({ pools, selected, onSelect, addPool }) {
  return <div className="ap-club-pools" role="group" aria-label="League pools">
    {pools.map((pool, index) => <button className="ap-secondary" type="button" key={pool.id}
      aria-pressed={pool.id === selected} onClick={() => onSelect(pool.id)}>
      <span>{pool.name || `Pool ${index + 1}`}</span><small>{pool.entries.length} entries</small>
    </button>)}
    {addPool && <button className="ap-secondary" type="button" onClick={addPool} disabled={pools.length >= 16}>
      <Plus size={15} /> Add pool
    </button>}
  </div>;
}

function PoolEditor({ pool, pools, update, remove, context, size }) {
  const [searchEntry, setSearchEntry] = useState(null);
  const assigned = useMemo(() => new Set(pools.flatMap(group => group.entries.flatMap(entry => entry.players.map(player => player.id)))), [pools]);
  const search = useCallback((query, signal) => findTeamLeaguePlayers(context, query, signal, assigned), [context, assigned]);
  function updateEntries(entries) { update({ entries }); }
  function addEntry() {
    const id = crypto.randomUUID();
    updateEntries([...pool.entries, { id, players: [] }]);
    setSearchEntry(id);
  }
  function addPlayer(entry, player) {
    if (!player || assigned.has(String(player.id)) || entry.players.length >= size) return;
    const players = [...entry.players, { id: String(player.id), name: player.name }];
    updateEntries(pool.entries.map(row => row.id === entry.id ? { ...row, players } : row));
    if (players.length === size) setSearchEntry(null);
  }
  return <div className="ap-club-work-area">
    <div className="ap-league-team-picker">
      <label>Pool name<input value={pool.name} maxLength={120} onChange={event => update({ name: event.target.value })} /></label>
      {remove && <button className="ap-text-button" type="button" onClick={remove}>Remove selected pool</button>}
    </div>
    <ul className="ap-club-entries">
      {pool.entries.map((entry, index) => <li key={entry.id}>
        <div><strong>{entry.players.map(player => player.name).join(' / ') || `Entry ${index + 1}`}</strong>
          {entry.players.length < size && <small>{entry.players.length === 0 ? 'Choose a player' : 'Choose a partner'}</small>}</div>
        <div className="ap-league-nav">
          {entry.players.length < size && searchEntry !== entry.id && <button type="button" className="ap-secondary"
            onClick={() => setSearchEntry(entry.id)}>{entry.players.length ? 'Add partner' : 'Select player'}</button>}
          <button className="ap-text-button" type="button" aria-label={`Remove entry ${index + 1}`} onClick={() => {
            updateEntries(pool.entries.filter(row => row.id !== entry.id));
            if (searchEntry === entry.id) setSearchEntry(null);
          }}>Remove</button>
        </div>
        {searchEntry === entry.id && <div className="ap-club-search">
          <EventPlayerSearch key={entry.players.length} selected={null} onSelect={player => addPlayer(entry, player)} search={search}/>
          <button className="ap-text-button" type="button" onClick={() => setSearchEntry(null)}>Close search</button>
        </div>}
      </li>)}
    </ul>
    <button className="ap-secondary" type="button" disabled={pool.entries.length >= 24} onClick={addEntry}><Plus size={15} /> {size === 2 ? 'Add pair' : 'Add player'}</button>
  </div>;
}

function ClubSetup({ season, round, pools, setPools, size, setSize, promote, setPromote, dirty, editable, context, selected, onSelect, review, onNext, signupSize, notice }) {
  const [error, setError] = useState('');
  const pool = pools.find(item => item.id === selected) ?? pools[0];
  const entryCount = pools.reduce((total, item) => total + item.entries.length, 0);
  const edit = (value) => { setError(''); setPools(value); };
  function reviewSetup() {
    try {
      const data = reviewClubSetup(pools, promote, size);
      setError('');
      review({ action: 'save_setup', title: 'Save pool setup', data,
        detail: `Save ${entryCount} ${size === 2 ? 'pairs' : 'players'} across ${pools.length} ${pools.length === 1 ? 'pool' : 'pools'}.` });
    } catch (problem) { setError(problem.message); }
  }
  return <section className="ap-section ap-league-panel" aria-label="Pools and players">
    <header><div><h3>Pools and players</h3><p>{editable ? 'Add players from the 4M directory. Each entry plays every other entry in its pool.' : `Saved entries for round ${round.number}.`}</p></div></header>
    {editable && <div className="ap-league-grid">
      <label>Entry format<select value={size} disabled={entryCount > 0 || Boolean(signupSize)} onChange={event => setSize(Number(event.target.value))}>
        <option value={2}>Doubles</option><option value={1}>Singles</option>
      </select></label>
      <label>Promotion and relegation<select value={promote} onChange={event => { setPromote(event.target.value); setError(''); }}>
        <option value="0">Keep pools unchanged</option>
        {[1, 2, 3].map(count => <option key={count} value={count}>{count} {count === 1 ? 'entry moves' : 'entries move'} between adjacent pools</option>)}
      </select></label>
    </div>}
    {notice && <p role="status">{notice}</p>}
    <div className="ap-club-pool-layout">
      <PoolSelector pools={pools} selected={pool?.id} onSelect={onSelect} addPool={editable && round.number === 1 ? () => {
        const id = crypto.randomUUID();
        const names = new Set(pools.map(item => item.name.toLowerCase().trim()));
        const index = Array.from({ length: 16 }, (_, offset) => offset + 1).find(index => !names.has(`pool ${index}`));
        edit([...pools, { id, name: `Pool ${index}`, entries: [] }]);
        onSelect(id);
      } : undefined}/>
      {pool ? editable ? <PoolEditor key={pool.id} pool={pool} pools={pools} context={context} size={size}
        update={changes => edit(pools.map(item => item.id === pool.id ? { ...item, ...changes } : item))}
        remove={round.number === 1 ? () => edit(pools.filter(item => item.id !== pool.id)) : undefined}/>
        : <ul className="ap-club-entries">{pool.entries.map(entry => <li key={entry.id}>{entry.name}</li>)}</ul>
        : <p>Create a pool to start adding players.</p>}
    </div>
    {error && <p role="alert">{error}</p>}
    <footer>
      {editable && dirty && <button className="ap-primary" type="button" onClick={reviewSetup}>Review pool setup</button>}
      {!dirty && season.rounds.length > 0 && <button className="ap-secondary" type="button" onClick={onNext}>
        Go to fixtures <ArrowRight size={15} />
      </button>}
    </footer>
  </section>;
}

function BatchBooking({ event, pool, rows, apply }) {
  const [input, setInput] = useState({ date: event.start_date ?? '', time: '', court: '', minutes: '60' });
  function field(key) {
    return { value: input[key], onChange: event => setInput({ ...input, [key]: event.target.value }) };
  }
  return <details className="ap-league-planner"><summary>Fill open bookings in this pool</summary>
    <p>Starting from the time below, place unbooked fixtures one after another on the same court. Review the times before saving.</p>
    <div className="ap-league-grid">
      <label>Start date<input type="date" {...field('date')} /></label>
      <label>Start time (SAST)<input type="time" {...field('time')} /></label>
      <label>Court<input maxLength={120} {...field('court')} /></label>
      <label>Minutes per fixture<input type="number" min={1} max={1440} {...field('minutes')} /></label>
    </div>
    <button type="button" className="ap-secondary" onClick={() => apply(() => fillClubBookings(pool.fixtures, rows, input))}>Fill bookings</button>
  </details>;
}

function ClubTimeProposals({ context, season, round, review, onReload }) {
  const [request, setRequest] = useState(0);
  const [view, setView] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const show = state => { if (!controller.signal.aborted) setView({ context, season, request, ...state }); };
    loadClubTimeProposals({ ...context, signal: controller.signal }, season)
      .then(proposals => show({ proposals }))
      .catch(error => show({ error }));
    return () => controller.abort();
  }, [context, season, request]);
  const loaded = view?.season === season && view.context === context && view.request === request ? view : null;
  if (!loaded) return <p role="status">Checking proposed match times…</p>;
  if (loaded.proposals === null) return null;
  const reloadRound = loaded.error?.cause === 'club-season-changed';
  const fixtures = fixtureDetailsFor(round);
  return <section className="ap-league-planner" aria-label="Proposed match times">
    <div className="ap-club-report-heading"><h4>Proposed match times</h4>
      <button type="button" className="ap-secondary" onClick={reloadRound ? onReload : () => setRequest(value => value + 1)}>
        {reloadRound ? 'Refresh round' : loaded.error ? 'Retry proposed times' : 'Refresh proposed times'}
      </button>
    </div>
    {loaded.error ? <p role="alert">{loaded.error.message}</p>
      : !loaded.proposals.length ? <p>No proposed times waiting for a court.</p>
        : <ul className="ap-club-entries">{loaded.proposals.map(proposal => {
          const { match, pool } = fixtures.get(proposal.fixtureId);
          return <li key={proposal.fixtureId}>
            <div><strong>{match}</strong><p>{southAfricaTime.format(new Date(proposal.startsAt))} SAST</p>
              <small>{pool} · {proposal.status === 'agreed' ? 'Time agreed · court pending' : 'Awaiting opponents'}</small></div>
            <button type="button" className="ap-secondary" aria-label={`Review booking for ${match}`}
              onClick={() => review({ action: 'book_time_proposal', title: 'Review proposed booking', proposal, match, pool })}>
              Review booking
            </button>
          </li>;
        })}</ul>}
  </section>;
}

function ClubFixtures({ context, season, round, event, rows, setRows, dirty, setupDirty, current, pool,
  onSelect, review, onSetup, onReload, signupBlocker, onSignup }) {
  const table = useTableSort([
    ['Fixture', row => [names.get(row.homeId), names.get(row.awayId)]],
    ['Start (SAST)', row => booking(row).starts], ['Court', row => booking(row).court],
    ['Minutes', row => Number(booking(row).duration) || null],
  ]);
  const [error, setError] = useState('');
  const allFixtures = fixturesOf(round), hasFixtures = allFixtures.length > 0;
  const editable = current && round.state !== 'completed';
  const roundDraft = current && round.state === 'draft';
  const canPublish = event.is_visible !== false && (event.sanction_status ?? 'approved') === 'approved'
    && (event.registration_access ?? 'public') === 'public';
  const poolFixtures = pool?.fixtures ?? [];
  const bookings = new Map(rows.map(row => [row.id, row]));
  const booking = fixture => bookings.get(fixture.id) ?? leagueScheduleRow(fixture);
  const names = new Map(pool?.entries.map(entry => [entry.id, entry.name]));
  function editRows(value) { setError(''); setRows(value); }
  function editRow(id, change) { editRows(rows.map(row => row.id === id ? { ...row, ...change } : row)); }
  function reviewSchedule() {
    try {
      const fixtures = reviewClubBookings(rows, round, event);
      if (!fixtures.length) return;
      setError('');
      review({ action: 'save_schedule', title: 'Save fixture bookings', data: { fixtures },
        detail: `Save ${fixtures.length} ${fixtures.length === 1 ? 'booking change' : 'booking changes'} in South Africa time.`,
        changes: fixtures.map(booking => {
          const group = round.pools.find(item => item.fixtures.some(fixture => fixture.id === booking.id));
          const fixture = group.fixtures.find(item => item.id === booking.id);
          const match = [fixture.homeId, fixture.awayId].map(id => group.entries.find(entry => entry.id === id).name).join(' vs ');
          return { id: booking.id, match, label: booking.startsAt
            ? `${southAfricaTime.format(new Date(booking.startsAt))} · ${booking.court} · ${booking.durationMinutes} min`
            : 'Booking cleared' };
        }) });
    } catch (problem) { setError(problem.message); }
  }
  return <section className="ap-section ap-league-panel" aria-label="Fixtures and schedule">
    <header><div><h3>Fixtures and schedule</h3><p>{hasFixtures ? 'Book courts in South Africa time, or leave fixtures open for players to arrange.' : 'Generate one round robin in each saved pool.'}</p></div></header>
    {current && round.state === 'published' && <ClubTimeProposals context={context} season={season} round={round}
      review={review} onReload={onReload}/>}
    {setupDirty && <p>Review and save pool setup before generating fixtures.</p>}
    {roundDraft && !hasFixtures && signupBlocker && <p>{signupBlocker}</p>}
    {hasFixtures && <div className="ap-club-pool-layout">
      <PoolSelector pools={round.pools} selected={pool?.id} onSelect={onSelect}/>
      <div className="ap-club-work-area">
        {editable && poolFixtures.some(fixture => fixture.status === 'unplayed') && <BatchBooking event={event} pool={pool} rows={rows}
          apply={fill => { try { editRows(fill()); } catch (problem) { setError(problem.message); } }}/>}
        <div className="ap-league-table" tabIndex={0} aria-label="Fixture bookings">
          <table><thead><tr>{table.headers}{editable && <th scope="col">Booking</th>}</tr></thead>
            <tbody>{table.order(poolFixtures).map((fixture, index) => {
              const row = booking(fixture);
              const canEdit = editable && fixture.status !== 'played';
              return <tr key={fixture.id}>
                <th scope="row"><strong>{names.get(fixture.homeId)}</strong><br/>vs {names.get(fixture.awayId)}</th>
                <td>{canEdit ? <input type="datetime-local" step="60" aria-label={`Fixture ${index + 1} starts (SAST)`} value={row.starts}
                  onChange={event => editRow(fixture.id, { starts: event.target.value, duration: row.duration || '60' })}/>
                  : fixture.startsAt ? southAfricaTime.format(new Date(fixture.startsAt)) : 'To arrange'}</td>
                <td>{canEdit ? <input aria-label={`Fixture ${index + 1} court`} maxLength={120} value={row.court}
                  onChange={event => editRow(fixture.id, { court: event.target.value })}/> : fixture.court ?? '—'}</td>
                <td>{canEdit ? <input type="number" min={1} max={1440} aria-label={`Fixture ${index + 1} duration`} value={row.duration}
                  onChange={event => editRow(fixture.id, { duration: event.target.value })}/> : fixture.durationMinutes ?? '—'}</td>
                {editable && <td>{canEdit && (row.starts || row.court) && <button type="button" className="ap-text-button"
                  aria-label={`Clear booking for fixture ${index + 1}`} onClick={() => editRow(fixture.id, { starts: '', court: '', duration: '' })}>Clear</button>}</td>}
              </tr>;
            })}</tbody>
          </table>
        </div>
      </div>
    </div>}
    {error && <p role="alert">{error}</p>}
    {roundDraft && hasFixtures && !canPublish && <p>Make the approved event public in Calendar to publish this round.</p>}
    <footer>
      {roundDraft && !hasFixtures && (signupBlocker ? <button type="button" className="ap-secondary" onClick={onSignup}>Review registration</button>
        : round.pools.length && !setupDirty ? <button type="button" className="ap-primary" onClick={() =>
        review({ action: 'generate', title: 'Generate fixtures', detail: 'Create private fixtures for every pairing in the saved pools.' })}>Generate fixtures</button>
        : <button type="button" className="ap-secondary" onClick={onSetup}>Go to pool setup</button>)}
      {editable && dirty && <button type="button" className="ap-primary" onClick={reviewSchedule}>Review bookings</button>}
      {roundDraft && hasFixtures && <>
        <button type="button" className="ap-primary" disabled={dirty || !canPublish} onClick={() => review({ action: 'publish',
          title: 'Publish round', detail: `Release ${allFixtures.length} fixtures and saved bookings to the public event page. Fixtures without bookings can be arranged by players.` })}>Publish round</button>
        <button type="button" className="ap-secondary" onClick={() => review({ action: 'reset', title: 'Reset fixtures',
          detail: 'Remove the private fixtures and their bookings so you can edit pool setup.' })}>Reset fixtures</button>
      </>}
    </footer>
  </section>;
}

const scoreLabel = sets => sets.map(set => set.join('–')).join(', ');

function ClubScoreReports({ context, season, round, review, onReload }) {
  const [request, setRequest] = useState(0);
  const [view, setView] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const show = next => { if (!controller.signal.aborted) setView({ context, season, request, ...next }); };
    loadClubScoreSubmissions({ ...context, signal: controller.signal }, season)
      .then(reports => show({ reports }))
      .catch(error => show({ error }));
    return () => controller.abort();
  }, [context, season, request]);
  const loaded = view?.season === season && view.context === context && view.request === request ? view : null;
  if (!loaded) return <p role="status">Checking score reports…</p>;
  if (loaded.reports === null) return null;
  const reloadRound = loaded.error?.cause === 'club-season-changed';
  const fixtures = fixtureDetailsFor(round);
  return <section className="ap-league-planner ap-club-score-reports" aria-label="Pending score reports">
    <div className="ap-club-report-heading"><h4>Pending score reports</h4>
      <button type="button" className="ap-secondary" onClick={reloadRound ? onReload : () => setRequest(value => value + 1)}>
        {reloadRound ? 'Refresh round' : loaded.error ? 'Retry score reports' : 'Refresh reports'}
      </button>
    </div>
    {loaded.error ? <p role="alert">{loaded.error.message}</p>
      : !loaded.reports.length ? <p>No scores waiting for review.</p>
        : <ul className="ap-club-entries">{loaded.reports.map(report => {
          const { match, pool } = fixtures.get(report.fixtureId);
          return <li key={report.id}>
            <div><strong>{match}</strong><p>{scoreLabel(report.sets)}</p><small>{pool} · Reported by {report.playerName}</small></div>
            <button type="button" className="ap-secondary" aria-label={`Review score for ${match}, reported by ${report.playerName}`}
              onClick={() => review({ action: 'review_submission', title: 'Review reported score', submission: report, match })}>
              Review report
            </button>
          </li>;
        })}</ul>}
  </section>;
}

function ClubResults({ context, season, round, current, pool, onSelect, review, onReload }) {
  const table = useTableSort([
    ['Pos.', 'position'], ['Entry', row => names.get(row.entryId)], ['Played', 'played'], ['Won', 'wins'], ['Lost', 'losses'],
    ['Sets', row => [row.setsFor, row.setsAgainst]], ['Games', row => [row.gamesFor, row.gamesAgainst]],
  ]);
  const [unplayedAllowed, setUnplayedAllowed] = useState(false);
  const names = new Map(pool?.entries.map(entry => [entry.id, entry.name]));
  const all = fixturesOf(round), unplayed = all.filter(fixture => fixture.status === 'unplayed').length;
  const canScore = current && round.state === 'published';
  return <section className="ap-section ap-league-panel" aria-label="Results and standings">
    <header><div><h3>Results and standings</h3><p>{round.state === 'draft' ? 'Publish the round to record scores.' : `${all.length - unplayed} of ${all.length} fixtures played in round ${round.number}.`}</p></div></header>
    {canScore && <ClubScoreReports context={context} season={season} round={round} review={review} onReload={onReload}/>}
    {round.state !== 'draft' && pool && <div className="ap-club-pool-layout">
      <PoolSelector pools={round.pools} selected={pool.id} onSelect={onSelect}/>
      <div className="ap-club-work-area">
        <div className="ap-league-table ap-club-standings" tabIndex={0} aria-label="Pool standings">
          <table><thead><tr>{table.headers}</tr></thead>
            <tbody>{table.order(pool.standings).map(row => <tr key={row.entryId}><td>{row.position}</td><th scope="row">{names.get(row.entryId)}</th>
              <td>{row.played}</td><td>{row.wins}</td><td>{row.losses}</td><td>{row.setsFor}–{row.setsAgainst}</td><td>{row.gamesFor}–{row.gamesAgainst}</td></tr>)}</tbody>
          </table>
        </div>
        <ul className="ap-club-entries">{pool.fixtures.map(fixture => {
          const match = `${names.get(fixture.homeId)} vs ${names.get(fixture.awayId)}`;
          return <li key={fixture.id}><div><strong>{match}</strong>
            <small>{fixture.status === 'played' ? fixture.sets.map(set => `${set.home}–${set.away}`).join(', ') : 'Unplayed'}</small></div>
            {canScore && <button type="button" className="ap-secondary" aria-label={`${fixture.status === 'played' ? 'Edit' : 'Enter'} score for ${match}`}
              onClick={() => review({ action: 'save_result', title: 'Save result', fixture, match,
                home: names.get(fixture.homeId), away: names.get(fixture.awayId) })}>{fixture.status === 'played' ? 'Edit score' : 'Enter score'}</button>}
          </li>;
        })}</ul>
      </div>
    </div>}
    {canScore && unplayed > 0 && <label className="ap-club-checkbox"><input type="checkbox" checked={unplayedAllowed}
      onChange={event => setUnplayedAllowed(event.target.checked)}/> Finish with {unplayed} unplayed {unplayed === 1 ? 'fixture' : 'fixtures'}</label>}
    <footer>
      {canScore && <button type="button" className="ap-primary" disabled={unplayed > 0 && !unplayedAllowed} onClick={() => review({
        action: 'complete', title: 'Finish round', detail: unplayed
          ? `Finalise the standings with ${unplayed} unplayed ${unplayed === 1 ? 'fixture' : 'fixtures'}.` : 'Finalise the standings for this round.',
        data: { allowUnplayed: unplayed > 0 && unplayedAllowed },
      })}>Finish round</button>}
      {current && round.state === 'completed' && <button type="button" className="ap-primary" onClick={() => review({
        action: 'next_round', title: 'Create next round', detail: 'Use the final standings and the saved movement rule to create the next private pool setup.',
      })}>Create next round</button>}
    </footer>
  </section>;
}

function ClubReview({ context, session, season, review, onSaved, onClose }) {
  const titleId = useId(), saved = useRef(false);
  const [scores, setScores] = useState(() => review.fixture?.sets?.map(set => [String(set.home), String(set.away)]) ?? [['', ''], ['', '']]);
  const [booking, setBooking] = useState(() => {
    if (!review.proposal) return null;
    const fixture = fixturesOf(season.rounds.at(-1)).find(item => item.id === review.proposal.fixtureId);
    return leagueScheduleRow({ ...fixture, id: review.proposal.fixtureId, startsAt: review.proposal.startsAt, durationMinutes: fixture?.durationMinutes ?? 60 });
  });
  const [validated, setValidated] = useState(null), [validation, setValidation] = useState('');
  const [decision, setDecision] = useState(null);
  const [partner, setPartner] = useState('');
  const { bindDialog, busy, error, result, close, run } = useEventOperation({
    ...context, session, onSaved: value => { saved.current = true; onSaved(value, review); },
    onClose: change => onClose(change.refresh && !saved.current),
  });
  function submit(event) {
    event.preventDefault();
    if (review.action === 'refresh_registration') {
      run(({ isCurrent }) => refreshClubRegistration({ ...context, isCurrent }, season, review.preserveDraft));
      return;
    }
    if (review.signupAction) {
      let data = review.data;
      if (review.signupAction === 'pair') {
        const selected = review.partners.find(request => request.id === partner);
        if (!selected) return;
        data = { ...data, partnerRequestId: selected.id, partnerRevision: selected.revision };
      }
      run(({ isCurrent, onAttempt }) => saveClubRegistration({ ...context, isCurrent }, season, review.signupReceipt, review.signupAction, data, onAttempt));
      return;
    }
    if (review.submission) {
      reviewReport('approve');
      return;
    }
    if (review.proposal) {
      try { reviewClubProposedBooking(booking, season.rounds.at(-1), context.event); setValidation(''); }
      catch (problem) { setValidation(problem.message); return; }
      run(({ isCurrent, onAttempt }) => bookClubTimeProposal({ ...context, isCurrent }, season, review.proposal, booking, onAttempt));
      return;
    }
    if (review.fixture && !validated) {
      try { setValidated(reviewClubScore(scores)); setValidation(''); }
      catch (problem) { setValidation(problem.message); }
      return;
    }
    const data = review.fixture ? { fixtureId: review.fixture.id, sets: validated } : review.data ?? {};
    run(({ isCurrent, onAttempt }) => saveClubLeague({ ...context, isCurrent }, season, review.action, data, onAttempt));
  }
  function reviewReport(choice) {
    setDecision(choice);
    run(({ isCurrent, onAttempt }) => reviewClubScoreSubmission({ ...context, isCurrent }, season, review.submission, choice, onAttempt));
  }
  const confirmation = review.submission
    ? (decision === 'approve' ? 'Score approved and standings updated.' : 'Report declined.')
    : review.signupAction || review.action === 'refresh_registration' ? 'Registration updated.'
      : review.proposal ? 'Court booking saved.' : review.fixture ? 'Fixture result saved.' : 'Club League updated.';
  const bookingField = key => ({ value: booking[key], disabled: busy || Boolean(error), onChange: event => {
    setValidation('');
    setBooking(current => ({ ...current, [key]: event.target.value }));
  } });
  return <dialog className="ap-payment-dialog ap-league-dialog" ref={bindDialog} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><div><p>{context.event.event_name}</p><h2 id={titleId}>{review.title}</h2></div>
      <button type="button" className="ap-icon-button" aria-label="Close league review" disabled={busy} onClick={close}>×</button></header>
    <form onSubmit={submit}>
      {result ? <p role="status">{confirmation}</p> : review.submission ? <>
        <div className="ap-club-report-summary"><strong>{review.match}</strong><strong>{scoreLabel(review.submission.sets)}</strong>
          <p>Reported by {review.submission.playerName}</p></div>
        <p>Approve to record the score and update standings. Decline to let the player submit a correction.</p>
      </> : review.proposal ? <>
        <div className="ap-club-report-summary"><strong>{review.match}</strong>
          <p>{review.pool} · Proposed {southAfricaTime.format(new Date(review.proposal.startsAt))} SAST</p></div>
        <p>The saved court and time will appear in the public fixtures.</p>
        <div className="ap-league-grid">
          <label>Start (SAST)<input type="datetime-local" step="60" required {...bookingField('starts')}/></label>
          <label>Court<input maxLength={120} required {...bookingField('court')}/></label>
          <label>Minutes<input type="number" min={1} max={1440} required {...bookingField('duration')}/></label>
        </div>
      </> : review.fixture ? <>
        <p>{review.match}</p>
        {validated ? <p>{validated.map(set => set.join('–')).join(', ')}</p> : <>
          {scores.map((set, index) => <div className="ap-league-grid" key={index}>
            {set.map((score, side) => <label key={side}>Set {index + 1} · {side ? review.away : review.home}
              <input type="number" min={0} max={32767} value={score} onChange={event => {
                setValidation('');
                setScores(scores.map((row, position) => position === index
                  ? row.map((value, slot) => slot === side ? event.target.value : value) : row));
              }}/></label>)}
          </div>)}
          <button type="button" className="ap-text-button" onClick={() => { setValidation(''); setScores(scores.length === 2
            ? [...scores, ['', '']] : scores.slice(0, 2)); }}>{scores.length === 2 ? 'Add deciding set' : 'Remove deciding set'}</button>
        </>}
      </> : <><p>{review.detail}</p>{review.changes && <ul className="ap-league-review-list">{review.changes.map(change =>
        <li key={change.id}><strong>{change.match}</strong><span>{change.label}</span></li>)}</ul>}
        {review.partners && <div className="ap-league-grid"><label>Partner request<select value={partner} required
          disabled={busy || Boolean(error)} onChange={event => setPartner(event.target.value)}>
          <option value="">Choose a player</option>
          {review.partners.map(item => <option value={item.id} key={item.id}>{clubRequestName(item)}</option>)}
        </select></label></div>}
      </>}
      {(error || validation) && <p role="alert">{error || validation}</p>}
      <footer>
        <button type="button" className="ap-secondary" disabled={busy} onClick={close}>{result ? 'Done' : error ? 'Close and refresh' : 'Cancel'}</button>
        {validated && !result && !error && <button type="button" className="ap-secondary" disabled={busy} onClick={() => setValidated(null)}>Edit score</button>}
        {review.submission && !result && <button type="button" className="ap-secondary" disabled={busy || Boolean(error)}
          onClick={() => reviewReport('decline')}>Decline report</button>}
        {!result && <button type="submit" className="ap-primary" disabled={busy || Boolean(error) || Boolean(review.partners && !partner)}>
          {busy ? 'Saving…' : review.submission ? 'Approve score' : review.proposal ? 'Save court booking'
            : review.fixture && !validated ? 'Review score' : review.title}
        </button>}
      </footer>
    </form>
  </dialog>;
}

export default function NativeClubLeagueWorkspace({ client, session, scopeId, event, initialSeason, onSaved, onReload }) {
  const context = useMemo(() => ({ client, actorId: session.user.id, scopeId, event }), [client, session.user.id, scopeId, event]);
  const [season, setSeason] = useState(initialSeason);
  const [roundNumber, setRoundNumber] = useState(null);
  const [panel, setPanel] = useState(() => panelFor(initialSeason));
  const [poolId, setPoolId] = useState('');
  const [pools, setPools] = useState(() => initialSeason.rounds.at(-1)?.pools ?? roundDefaults.pools);
  const [size, setSize] = useState(() => firstEntrySize(initialSeason));
  const [promote, setPromote] = useState(() => String(initialSeason.promoteCount));
  const [rows, setRows] = useState(() => resetRows(initialSeason));
  const [dialog, setDialog] = useState(null);
  const [signupView, setSignupView] = useState(null);
  const [signupRequest, setSignupRequest] = useState(0);
  const [signupNotice, setSignupNotice] = useState('');

  const latest = season.rounds.at(-1) ?? roundDefaults;
  const round = season.rounds.find(row => row.number === roundNumber) ?? latest;
  const current = round === latest;
  const editable = current && round.state === 'draft' && !fixturesOf(round).length;
  const setupDirty = pools !== latest.pools || Number(promote) !== season.promoteCount;
  const rowsDirty = current && fixturesOf(round).some((fixture, index) => {
    const saved = leagueScheduleRow(fixture), row = rows[index];
    return row && (row.starts !== saved.starts || row.court !== saved.court || row.duration !== saved.duration);
  });
  const pool = round.pools.find(item => item.id === poolId) ?? round.pools[0];
  const displayedRows = current ? rows : fixturesOf(round).map(leagueScheduleRow);
  const registration = signupView?.context === context && signupView?.season === season && signupView?.request === signupRequest ? signupView : null;
  const showRegistration = current && registration?.receipt !== null && Boolean(registration || panel === 'registration');
  const activePanel = panel === 'registration' && !showRegistration ? panelFor(season) : panel;
  const signupSize = registration?.receipt?.entrySize;
  const entrySize = signupSize ?? size;
  useEffect(() => {
    if (!current) return;
    const controller = new AbortController();
    const show = update => {
      if (!controller.signal.aborted) setSignupView({ context, season, request: signupRequest, ...update });
    };
    loadClubRegistration({ ...context, signal: controller.signal }, season)
      .then(receipt => show({ receipt })).catch(error => show({ error }));
    return () => controller.abort();
  }, [context, season, signupRequest, current]);

  const retrySignup = () => setSignupRequest(value => value + 1);
  function configureSignup(requestedSize, open) {
    const closing = registration.receipt.open && !open;
    setDialog({ signupAction: 'configure', signupReceipt: registration.receipt,
      title: open ? 'Open registration' : closing ? 'Close registration' : 'Save closed registration',
      detail: open ? `Open ${requestedSize === 1 ? 'singles' : 'doubles'} requests for this round during the event’s registration window.`
        : closing ? 'Close new requests and finish reviewing the existing list.' : 'Save the format and review it before opening requests.',
      data: { entrySize: requestedSize, open } });
  }
  function reviewSignup(action, request, partners) {
    const name = clubRequestName(request);
    setDialog({ signupAction: action, signupReceipt: registration.receipt, partners,
      title: { approve: 'Approve request', decline: 'Decline request', pair: 'Pair requests' }[action],
      detail: action === 'pair' ? `Choose a partner for ${name} from the unpaired requests.`
        : action === 'approve' ? `Approve ${name} for pool assignment.` : `Decline the request from ${name}.`,
      data: { id: request.id, revision: request.revision } });
  }
  function reloadSignup(discard) {
    setDialog({ action: 'refresh_registration', preserveDraft: setupDirty && !discard,
      title: discard ? 'Discard draft and refresh' : 'Refresh saved round',
      detail: discard ? 'Discard your local pool edits and load the saved round and registration list.'
        : 'Load the latest registration list and keep your compatible pool edits.' });
  }
  function addApprovedEntries(targetId, requests) {
    if (!editable || !registration?.receipt?.editable) return;
    const existing = pools.find(item => item.id === targetId);
    const destination = existing ?? { id: crypto.randomUUID(), name: 'Pool 1', entries: [] };
    const assigned = new Set(pools.flatMap(item => item.entries.flatMap(entry => entry.players.map(player => player.id))));
    const approved = new Set(registration.receipt.requests.filter(item => item.status === 'approved'));
    const entries = [];
    for (const request of requests) {
      if (!approved.has(request) || request.players.some(player => assigned.has(player.id))) continue;
      request.players.forEach(player => assigned.add(player.id));
      entries.push({ id: crypto.randomUUID(), players: request.players });
    }
    if (!entries.length) return;
    const updated = { ...destination, entries: [...destination.entries, ...entries] };
    setPools(existing ? pools.map(item => item.id === existing.id ? updated : item) : [updated]);
    setSize(entrySize);
    setPoolId(updated.id);
    setSignupNotice(`Added ${entries.length} approved ${entries.length === 1 ? 'entry' : 'entries'} to ${updated.name}. Save pool setup to confirm.`);
    setPanel('setup');
  }
  function acceptRegistration({ receipt, season: saved }, review) {
    if (saved !== season) {
      const preserveDraft = review.signupAction || review.preserveDraft;
      if (!preserveDraft || !setupDirty) {
        setPools(saved.rounds.at(-1)?.pools ?? roundDefaults.pools);
        setPromote(String(saved.promoteCount));
      }
      setSeason(saved);
      setRows(resetRows(saved));
      setRoundNumber(null);
      if (saved.revision) onSaved(saved);
    }
    if (receipt.entrySize) setSize(receipt.entrySize);
    setSignupView({ context, season: saved, request: signupRequest, receipt });
  }
  function accept(saved, review) {
    if (review.signupAction || review.action === 'refresh_registration') {
      acceptRegistration(saved, review);
      return;
    }
    const { action } = review;
    const bookedFixtureId = review.proposal?.fixtureId;
    setSeason(saved);
    setPools(saved.rounds.at(-1).pools);
    setSize(firstEntrySize(saved));
    setPromote(String(saved.promoteCount));
    const savedRows = resetRows(saved);
    if (bookedFixtureId) {
      const previousBookings = new Map(resetRows(season).map(item => [item.id, item]));
      setRows(local => {
        const unsaved = new Map(local.map(item => [item.id, item]));
        return savedRows.map(row => row.id !== bookedFixtureId && JSON.stringify(previousBookings.get(row.id)) === JSON.stringify(row)
          ? unsaved.get(row.id) ?? row : row);
      });
    } else setRows(savedRows);
    setRoundNumber(null);
    setSignupNotice('');
    setPanel(['save_schedule', 'save_result', 'book_time_proposal'].includes(action) ? panel : panelFor(saved, action));
    onSaved(saved);
  }
  return <div className="ap-team-league ap-club-league">
    <header className="ap-tab-heading">
      <div><h2>Club League</h2><p>Round {round.number} · {statusNames[round.state]}</p></div>
      {season.rounds.length > 1 && <label className="ap-club-round-select">Choose round<select value={round.number} onChange={event => {
        const selected = Number(event.target.value);
        setRoundNumber(selected);
        setPanel(selected === latest.number ? panelFor(season) : 'results');
      }}>{season.rounds.map(item => <option key={item.number} value={item.number}>Round {item.number} · {statusNames[item.state]}</option>)}</select></label>}
    </header>
    <nav className="ap-league-nav" aria-label="Club League stages">
      {Object.entries(titles).filter(([step]) => step !== 'registration' || showRegistration).map(([step, label]) =>
        <button className={step === activePanel ? 'ap-primary' : 'ap-secondary'} key={step}
          type="button" aria-pressed={step === activePanel} onClick={() => setPanel(step)}>{label}</button>)}
    </nav>
    {activePanel === 'setup' && <ClubSetup season={season} round={round} pools={editable ? pools : round.pools}
      setPools={setPools} context={context} size={entrySize} setSize={setSize} promote={promote} setPromote={setPromote}
      dirty={editable && setupDirty} editable={editable} selected={poolId} onSelect={setPoolId} review={setDialog} onNext={() => setPanel('fixtures')}
      signupSize={signupSize} notice={signupNotice}/>}
    {activePanel === 'registration' && <>
      <NativeClubLeagueRegistration key={round.number} view={registration} event={event} pools={pools}
        savedPools={round.pools} size={entrySize} selected={poolId} onSelect={setPoolId} setupDirty={setupDirty}
        onReview={reviewSignup} onConfigure={configureSignup} onRetry={retrySignup} onReload={reloadSignup} onAdd={addApprovedEntries}/>
      {season.revision > 0 && <NativeClubLeagueFees key={`fees:${round.number}`} client={client} session={session} scopeId={scopeId}
        event={event} signup={registration?.receipt} mayIssue={round.state === 'draft'} onReloadSignup={retrySignup}/>}
    </>}
    {activePanel === 'fixtures' && <ClubFixtures key={round.number} context={context} season={season} round={round} event={event} rows={displayedRows}
      setRows={setRows} dirty={rowsDirty} setupDirty={current && setupDirty} current={current} pool={pool}
      onSelect={setPoolId} review={setDialog} onSetup={() => setPanel('setup')} onReload={onReload}
      signupBlocker={clubSignupBlocker(registration?.receipt, round.pools)} onSignup={() => setPanel('registration')}/>}
    {activePanel === 'results' && <ClubResults key={round.number} context={context} season={season} round={round} current={current} pool={pool}
      onSelect={setPoolId} review={setDialog} onReload={onReload}/>}
    {dialog && <ClubReview context={context} session={session} season={season} review={dialog} onSaved={accept}
      onClose={refresh => { setDialog(null); if (refresh) (dialog.signupAction ? retrySignup : onReload)(); }}/>}
  </div>;
}
