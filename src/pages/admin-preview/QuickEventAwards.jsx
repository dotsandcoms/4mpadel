import { rankingDivisions } from '../../../mobile/src/lib/website/ranking-tiers';
import { useTableSort } from './useTableSort.jsx';
import React, { useRef, useState } from 'react';
import { CheckCircle2, Trophy } from 'lucide-react';
import './QuickEventAwards.css';

function PlacementList({ awards }) {
  const table = useTableSort([
    ['Place', 'place'], ['Player', 'name'], ['Points', 'points'],
  ], { grid: 'table' });
  return <div className="ap-places" role="table" aria-label="SAPA points by player">
    <div role="row">
      {table.headers}
    </div>
    {table.order(awards).map(player => <div role="row" key={player.id}>
      <span role="cell">{player.place}</span>
      <span role="cell">{player.name} <small>#{player.id}</small></span>
      <strong role="cell">{player.points ?? '—'}</strong>
    </div>)}
  </div>;
}

export default function QuickEventAwards({ client, event }) {
  const [places, setPlaces] = useState({});
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const editing = result?.state === 'ready';
  const review = result?.state === 'review';
  const awarded = result?.state === 'awarded';
  const manual = result?.method === 'official_standings';
  const filled = result?.entries?.filter(row => places[row.id]).length;
  const count = result?.awards?.filter(row => row.points != null).length;

  async function request(positions, version) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const { data, error: failure } = await client.rpc('admin_quick_event_standings', {
        p_event_id: event.id,
        ...(positions ? { p_places: positions } : {}),
        ...(version ? { p_expected: version } : {}),
      });
      if (failure) throw failure;
      if (!['ready', 'review', 'awarded'].includes(data?.state)) throw new Error();
      setResult(data);
    } catch (failure) {
      if (!editing || failure?.code !== 'P0001') {
        setResult(null);
        setPlaces({});
      }
      setError(failure?.code === 'PGRST202' ? 'Standings awards aren’t enabled on this database yet.'
        : failure?.code === 'P0001' ? failure.message
          : 'Couldn’t verify the award status. Check again before continuing.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return <section className="ap-section ap-quick-award" aria-label="SAPA ranking points" aria-busy={busy}>
    <div className="ap-section-heading">
      <div><p className="ap-kicker">SAPA · {event.sapa_status}{result?.category && ' · ' + (result.scheduleVersion === 2 ? rankingDivisions[result.category - 1] : 'Category ' + result.category)}</p>
        <h2>{awarded ? 'Points awarded' : review ? 'Review points by player' : 'Final standings'}</h2>
      </div>
      {!result && <button type="button" className="ap-secondary" disabled={busy} onClick={() => request()}>
        <Trophy size={16} />{busy ? 'Checking…' : error ? 'Check again' : 'Review final standings'}
      </button>}
      {awarded && <CheckCircle2 aria-label="Awarded" size={22} />}
      {editing && <span>{filled} of {result.entries.length} placed</span>}
    </div>
    {editing && <>
      <p><strong>{result.format} · {result.divisionName}</strong> has no saved draw. Enter the official place for every entry.
        For two players tied in third, enter 3 for both and 5 for the next player. {result.scheduleVersion === 2 ? 'Shared places earn the points for the round reached. Resolve ties that span different rounds.' : 'Resolve ties that carry different points.'}</p>
      <div className="ap-enter-places">
        {result.entries.map(row => <label key={row.id}>
          <input aria-label={'Place for ' + row.members.map(p => p.name).join(' / ')}
            type="number" min="1" max={result.entries.length} placeholder="–" inputMode="numeric" disabled={busy}
            value={places[row.id] ?? ''} onChange={e => {
              const value = e.target.value;
              setError('');
              setPlaces(prev => ({ ...prev, [row.id]: value }));
            }} />
          <span>{row.members.map(p => p.name + ' #' + p.id).join(' / ')}</span>
        </label>)}
      </div>
    </>}
    {review && <p>{result.format} · {result.divisionName} · {manual ? 'Entered standings' : 'Completed draw'} · {count} players receiving points</p>}
    {(review || awarded) && <>
      <PlacementList awards={result.awards} />
      {count < result.awards.length && <p>Places beyond 32 fall outside the SAPA points table.</p>}
    </>}
    {review && <p>Confirm the final standings for {result.eventName}. This records all awards together and may notify the players.</p>}
    {error && <p role="alert">{error}</p>}
    {(editing || review) && <div className="ap-quick-award-actions">
      <button className="ap-secondary" type="button" disabled={busy} onClick={() => {
        setError('');
        setResult(review && manual ? { ...result, state: 'ready' } : null);
        if (editing) setPlaces({});
      }}>{review && manual ? 'Edit standings' : 'Cancel'}</button>
      {editing ? <button className="ap-primary" type="button" disabled={busy || filled !== result.entries.length}
        onClick={() => request(places)}>Review points</button>
        : <button className="ap-primary" type="button" disabled={busy || !result.version || !count}
          onClick={() => request(manual ? places : null, result.version)}>{busy ? 'Awarding…' : 'Confirm and award points'}</button>}
    </div>}
  </section>;
}
