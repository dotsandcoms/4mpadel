import React, { useRef, useState } from 'react';
import { CheckCircle2, Trophy } from 'lucide-react';
import './QuickEventAwards.css';

function winnerChoices(registrations) {
  const seen = new Set();
  return registrations.flatMap(row => {
    if (row.status !== 'registered' || row.withdrawn_at || !row.email) return [];
    const key = [row.email, row.partner_email].filter(Boolean).map(s => s.trim().toLowerCase()).sort().join('|');
    if (seen.has(key)) return [];
    seen.add(key);
    const names = [row.full_name || row.email, row.partner_name || row.partner_email].filter(Boolean);
    return [{ id: row.id, label: names.join(' / ') }];
  }).sort((a, b) => a.label.localeCompare(b.label));
}

export default function QuickEventAwards({ client, event, registrations }) {
  const [entry, setEntry] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const choices = winnerChoices(registrations);
  const review = result?.state === 'review';
  const awarded = result?.state === 'awarded';
  const selected = choices.some(choice => String(choice.id) === entry);

  async function request(registrationId, version) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const { data, error: failure } = await client.rpc('admin_quick_event_winner_points', {
        p_event_id: event.id,
        ...(registrationId ? { p_registration_id: registrationId } : {}),
        ...(version ? { p_expected: version } : {}),
      });
      if (failure) throw failure;
      if (!['ready', 'review', 'awarded'].includes(data?.state)) throw new Error();
      setResult(data);
    } catch (failure) {
      setResult(null);
      setEntry('');
      setError(failure?.code === 'PGRST202' ? 'Winner awards aren’t enabled on this database yet.'
        : failure?.code === 'P0001' ? failure.message
          : 'Couldn’t verify the award status. Check again before continuing.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return <section className="ap-section ap-quick-award" aria-label="SAPA winner points" aria-busy={busy}>
    <div className="ap-section-heading">
      <div><p className="ap-kicker">SAPA · {event.sapa_status}</p>
        <h2>{awarded ? 'Winner points awarded' : review ? 'Confirm the winners' : 'Winner points'}</h2>
      </div>
      {!result && <button type="button" className="ap-secondary" disabled={busy} onClick={() => request()}>
        <Trophy size={16} />{busy ? 'Checking…' : error ? 'Check again' : 'Review winner points'}
      </button>}
      {awarded && <CheckCircle2 aria-label="Awarded" size={22} />}
    </div>
    {error && <p role="alert">{error}</p>}
    {result?.state === 'ready' && <>
      <p>{result.divisionName} · Category {result.category} · <strong>{result.points} points per winner</strong></p>
      {choices.length ? <div className="ap-quick-award-actions">
        <label>Winning entry
          <select value={selected ? entry : ''} onChange={e => setEntry(e.target.value)} disabled={busy}>
            <option value="">Choose a player or pair</option>
            {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
          </select>
        </label>
        <button className="ap-primary" type="button" disabled={!selected || busy}
          onClick={() => request(entry)}>Review award</button>
      </div> : <p>No active registrations for this event.</p>}
    </>}
    {(review || awarded) && <div role="status">
      {result.winners.map(person => <div className="ap-quick-winner" key={person.id}>
        <span>{person.name} <small>#{person.id}</small></span><strong>{person.points} points</strong>
      </div>)}
    </div>}
    {review && <>
      <p>Confirm the final result for {result.eventName} · {result.divisionName} · {result.tier} · Category {result.category}.
        This records the points once and may notify the winners.</p>
      <div className="ap-quick-award-actions">
        <button className="ap-secondary" type="button" disabled={busy}
          onClick={() => setResult({ ...result, state: 'ready' })}>Change entry</button>
        <button className="ap-primary" type="button" disabled={busy || !selected || !result.version}
          onClick={() => request(entry, result.version)}>{busy ? 'Awarding…' : 'Confirm and award points'}</button>
      </div>
    </>}
  </section>;
}
