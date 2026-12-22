import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import SearchableDropdown from '../../components/SearchableDropdown';
import { Dialog } from './PlayersWorkspace';
import EventEntryForm, { EventEntryPaymentLinks } from './EventEntryForm';
import { choosePlayerRanking, entryDivisions, entryEvents, rankingTitle, registerForPlayer } from './playerDelegation';
import { dateLabel } from './playersData';
import { southAfricanToday } from '../../utils/licenseReporting';

export default function PlayerActionDialog({ player, client, userId, scopeId, onClose, onSaved, ranking }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [list, setList] = useState(null);
  const [selectedId, setSelectedId] = useState('');
  const [divisions, setDivisions] = useState(null);
  const active = useRef(false);
  const lock = useRef(false);
  const event = list?.find(row => String(row.id) === selectedId);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (ranking) return;
    const controller = new AbortController();
    const current = () => active.current && !controller.signal.aborted;
    const context = {userId, scopeId, isCurrent:current};
    const read = event ? entryDivisions(client, event, context, controller.signal)
      : entryEvents(client, player, context, controller.signal);
    read.then(rows => {
      if (!current()) return;
      if (event) setDivisions(rows);
      else setList(rows);
    }).catch(err => { if (current()) setError(err.message || 'Could not load events. Reopen registration.'); });
    return () => controller.abort();
  }, [player, client, userId, scopeId, ranking, event]);

  const context = { userId, scopeId, isCurrent: () => active.current };
  const confirmRanking = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const patch = await choosePlayerRanking(client, player, ranking, context);
      if (active.current) onSaved(patch, 'Primary ranking updated.');
    } catch (err) {
      if (active.current) { setError(err.message); setBusy(false); }
    }
  };
  const close = () => {
    if (busy) return;
    if (receipt) onSaved(null, 'Registration added. Payment is pending.');
    else onClose();
  };
  const today = southAfricanToday();
  const previous = row => String(row.end_date || row.start_date || '').slice(0,10) < today;
  const options = list && [...list.filter(row => !previous(row)).reverse(), ...list.filter(previous)];

  return <Dialog title={ranking ? 'Change primary ranking' : receipt ? 'Registration added' : 'Register for an event'}
    kicker={'Acting for ' + (player.name || 'player #' + player.id)} onClose={close} busy={busy} className="pp-player-action">
    <div className="pp-player-action-body">
      {error && <p role="alert">{error}</p>}
      {ranking ? <>
        <p>Show <strong>{rankingTitle(ranking)}</strong> on {player.name}’s profile as rank {ranking.rank} with {ranking.points ?? 0} points.</p>
        <p>This changes the displayed ranking only. Event awards stay the same.</p>
        <footer className="pp-actions">
          <button type="button" className="ap-secondary" disabled={busy} onClick={close}>Cancel</button>
          <button type="button" className="ap-primary" disabled={busy || Boolean(error)} onClick={confirmRanking}>{busy ? 'Saving…' : 'Confirm ranking'}</button>
        </footer>
      </> : receipt ? <>
        <p role="status">{receipt.players.map(row => row.name || row.email).join(' / ')} · {event.event_name} · {receipt.division.name} · Payment pending</p>
        {receipt.warnings?.map(warning => <p role="alert" key={warning}>{warning}</p>)}
        <EventEntryPaymentLinks links={receipt.links} />
        <button type="button" className="ap-primary" onClick={close}>Return to My Events</button>
      </> : <>
        {!error && !list && <p role="status">Loading events…</p>}
        {list?.length === 0 && <p>No events available for staff registration.</p>}
        {list?.length > 0 && <label>Event
          <SearchableDropdown disabled={busy} value={selectedId} onChange={e => {
            if (busy || e.target.value === selectedId) return;
            setError(''); setDivisions(null); setSelectedId(e.target.value);
          }}>
            <option value="">Choose an event</option>
            {options.map(row => <option key={row.id} value={row.id}>{row.event_name} · {dateLabel(row.start_date)}{previous(row) ? ' · Past' : ''}</option>)}
          </SearchableDropdown>
        </label>}
        {event && !divisions && !error && <p role="status">Checking event access and divisions…</p>}
        {event && divisions?.length === 0 && <p>No active divisions available for this event.</p>}
        {event && divisions?.length > 0 && <EventEntryForm key={event.id} event={event} divisions={divisions}
          fixedPlayer={player} onBusy={value => { if (active.current) setBusy(value); }}
          entryAccess={{ client, expectedUserId: userId, scopeId }}
          save={draft => registerForPlayer(client, player, context, event, draft)}
          onReview={saved => { if (active.current) setReceipt(saved); }} />}
      </>}
    </div>
  </Dialog>;
}
