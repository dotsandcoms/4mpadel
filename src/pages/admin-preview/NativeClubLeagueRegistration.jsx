import { useTableSort } from './useTableSort.jsx';
import { useState } from 'react';
import { clubRegistrationPlacements, clubRequestName } from './nativeClubLeague.js';

const labels = { invited: 'Invitation sent', pending: 'Pending review', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn' };

function RequestRows({ requests, saved, placements, savedPlacements, onReview }) {
  const table = useTableSort([
    ['Entry', clubRequestName],
    ['Status', row => row.status === 'pending' && saved.entrySize === 2 && row.players.length === 1 ? 'Needs partner' : labels[row.status]],
    ['Pool', row => {
      const placement = placements.get(row.id);
      return placement?.pool?.name ?? (placement?.conflict ? 'Players in a different entry' : placement ? 'Unassigned' : null);
    }], ['Actions'],
  ]);
  const singles = saved.requests.filter(row => row.status === 'pending' && row.players.length === 1);
  return <div className="ap-league-table" tabIndex={0} aria-label="Club League registration requests">
    <table>
      <thead><tr>{table.headers}</tr></thead>
      <tbody>{table.order(requests).map(request => {
        const pending = request.status === 'pending';
        const needsPartner = pending && saved.entrySize === 2 && request.players.length === 1;
        const partners = needsPartner ? singles.filter(candidate => candidate.id !== request.id
          && candidate.players[0].id !== request.players[0].id) : [];
        const placement = placements.get(request.id);
        const savedPlacement = savedPlacements.get(request.id);
        const canDecline = pending || request.status === 'invited' || (request.status === 'approved'
          && !placement?.pool && !placement?.conflict && !savedPlacement?.pool && !savedPlacement?.conflict);
        return <tr key={request.id}>
          <th scope="row">{clubRequestName(request)}</th>
          <td>{needsPartner ? 'Needs partner' : labels[request.status]}</td>
          <td>{placement?.pool?.name ?? (placement?.conflict ? 'Players in a different entry' : placement ? 'Unassigned' : '—')}</td>
          <td>{saved.editable && canDecline && <div className="ap-league-filters">
            {pending && !needsPartner && <button className="ap-secondary" type="button" aria-label={`Approve ${clubRequestName(request)}`}
              onClick={() => onReview('approve', request)}>Approve</button>}
            {partners.length > 0 && <button className="ap-secondary" type="button" aria-label={`Pair ${clubRequestName(request)}`}
              onClick={() => onReview('pair', request, partners)}>Pair requests</button>}
            <button className="ap-text-button" type="button" aria-label={`Decline ${clubRequestName(request)}`}
              onClick={() => onReview('decline', request)}>Decline</button>
          </div>}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

export default function NativeClubLeagueRegistration({ view, event, pools, savedPools, size, selected, onSelect, setupDirty,
  onConfigure, onReview, onRetry, onReload, onAdd }) {
  const [formatChoice, setFormatChoice] = useState(null);
  const saved = view?.receipt;
  const ready = view && Object.hasOwn(view, 'receipt');
  const readError = view?.error;
  const placements = clubRegistrationPlacements(saved, pools);
  const byRequest = new Map(placements.map(item => [item.request.id, item]));
  const savedPlacements = new Map(clubRegistrationPlacements(saved, savedPools).map(item => [item.request.id, item]));
  const awaiting = placements.filter(item => !item.pool && !item.conflict);
  const conflicts = placements.filter(item => item.conflict);
  const active = saved?.requests.filter(request => ['invited', 'pending'].includes(request.status)) ?? [];
  const reviewed = saved?.requests.filter(request => !['invited', 'pending'].includes(request.status)) ?? [];
  const pool = pools.find(item => item.id === selected) ?? pools[0];
  const hasEntries = [...pools, ...savedPools].some(item => item.entries.length > 0);
  const canChooseFormat = saved?.editable && !hasEntries && !saved.open && saved.requests.length === 0;
  const format = canChooseFormat && formatChoice?.revision === saved.signupRevision ? formatChoice.size : saved?.entrySize ?? size;
  const canOpen = event.is_visible !== false && (event.registration_access ?? 'public') === 'public'
    && (event.sanction_status ?? 'approved') === 'approved';
  const available = Math.min(24 - (pool?.entries.length ?? 0), 128 - pools.reduce((total, item) => total + item.entries.length, 0));

  return <section className="ap-section ap-league-panel" aria-label="Club League registration">
    <header>
      <div><h3>Registration</h3><p>{saved?.open ? 'Players can request a place from the event page during its registration window.'
        : saved?.configured ? 'Registration is closed. Review requests and assign approved entries to pools.'
          : 'Choose singles or doubles to let players request a place from the event page.'}</p></div>
      {saved && <button type="button" className="ap-secondary" onClick={onRetry}>Refresh requests</button>}
    </header>
    {!ready && !readError && <p role="status">Checking registration and requests…</p>}
    {readError && <>
      <p role="alert">{readError.message}</p>
      <footer>{readError.cause === 'club-signup-changed' ? <>
        <button type="button" className="ap-primary" onClick={() => onReload(false)}>Refresh saved round</button>
        {setupDirty && <button type="button" className="ap-secondary" onClick={() => onReload(true)}>Discard draft and refresh</button>}
      </> : <button type="button" className="ap-secondary" onClick={onRetry}>Retry registration check</button>}</footer>
    </>}
    {saved && <>
      <div className="ap-league-grid">
        <label>Registration format<select value={format} disabled={!canChooseFormat}
          onChange={event => setFormatChoice({ revision: saved.signupRevision, size: Number(event.target.value) })}>
          <option value={1}>Singles</option><option value={2}>Doubles</option>
        </select></label>
      </div>
      {saved.editable && <>
        {!saved.open && !canOpen && <p>Make the approved event public in Calendar to open registration.</p>}
        <footer>
          <button type="button" className="ap-primary" disabled={!saved.open && !canOpen}
            onClick={() => onConfigure(format, !saved.open)}>
            {saved.open ? 'Close registration' : 'Open registration'}
          </button>
          {(!saved.configured || format !== saved.entrySize) && <button type="button" className="ap-secondary"
            onClick={() => onConfigure(format, false)}>Save closed setup</button>}
        </footer>
      </>}
      {saved.configured && <>
        {active.length ? <RequestRows requests={active} saved={saved} placements={byRequest} savedPlacements={savedPlacements} onReview={onReview}/>
          : <p>No requests waiting for review.</p>}
        {reviewed.length > 0 && <details className="ap-league-planner"><summary>Reviewed requests ({reviewed.length})</summary>
          <RequestRows requests={reviewed} saved={saved} placements={byRequest} savedPlacements={savedPlacements} onReview={onReview}/>
        </details>}
        {saved.editable && (awaiting.length > 0 || conflicts.length > 0) && <div className="ap-league-planner">
          <h4>Assign approved entries</h4>
          {conflicts.length > 0 && <p>Review the draft pool placement for {conflicts.map(item => clubRequestName(item.request)).join(', ')}.</p>}
          {awaiting.length > 0 && <>
            <p>{awaiting.length} approved {awaiting.length === 1 ? 'entry needs' : 'entries need'} a pool. Save the pool setup after adding them.</p>
            {pool && <div className="ap-league-filters"><label>Assign to pool<select value={pool.id} onChange={event => onSelect(event.target.value)}>
              {pools.map((item, index) => <option value={item.id} key={item.id}>{item.name || `Pool ${index + 1}`}</option>)}
            </select></label></div>}
            <button type="button" className="ap-primary" disabled={available < 1}
              onClick={() => onAdd(pool?.id, awaiting.map(item => item.request).slice(0, available))}>
              {pool ? 'Add approved entries' : 'Create pool and add approved entries'}
            </button>
            {available < 1 && <p>Choose a pool with room for more entries.</p>}
          </>}
        </div>}
      </>}
    </>}
  </section>;
}
