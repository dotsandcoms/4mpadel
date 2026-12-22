import SearchableDropdown from "../../components/SearchableDropdown";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import EventPlayerSearch from './EventPlayerSearch';
import { registrationPaymentLink } from '../../utils/provisionalEntry.js';
import { canAddEventDummyPlayers, createDummyEventPlayer, isDummyEventPlayerEmail } from '../../utils/dummyEventPlayer.js';
import { verifyEventOperationAccess } from './eventOperationAccess.js';
import './EventEntryForm.css';

const money = value => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(value);
export function EventEntryPaymentLinks({ links = [] }) {
  const [notice, setNotice] = useState('');
  if (!links.length) return null;
  return <section className="ap-entry-payment-summary" aria-label="Pending payment links">
    <strong>Payment links</strong>
    {links.map(({ name, href }) => <div key={href} className="ap-player-payment-actions">
      <a className="ap-secondary" href={href} target="_blank" rel="noreferrer">Open payment page for {name}</a>
      <button type="button" className="ap-secondary" onClick={async () => {
        try { await navigator.clipboard.writeText(href); setNotice(`Payment link copied for ${name}.`); }
        catch { setNotice('Could not copy the payment link. Open the payment page to access it.'); }
      }}>Copy link for {name}</button>
    </div>)}
    <p role="status">{notice}</p>
  </section>;
}

function EntryPlayerPicker({ player, onSelect, search, canAddDummyPlayers }) {
  const dummy = canAddDummyPlayers && player?.isDummy === true;
  return <div className="ap-entry-player-picker">
    {canAddDummyPlayers && <div className="ap-player-payment-actions" role="group" aria-label="Player type">
      <button type="button" className={dummy ? 'ap-secondary' : 'ap-primary'} aria-pressed={!dummy}
        onClick={() => { if (dummy) onSelect(null); }}>4M profile</button>
      <button type="button" className={dummy ? 'ap-primary' : 'ap-secondary'} aria-pressed={dummy}
        onClick={() => { if (!dummy) onSelect({ isDummy: true, name: '' }); }}>Dummy player</button>
    </div>}
    {dummy ? <label>Dummy player name
      <input type="text" autoComplete="off" required value={player.name}
        onChange={event => onSelect({ isDummy: true, name: event.target.value })} />
    </label> : <EventPlayerSearch selected={player?.isDummy ? null : player} onSelect={onSelect} search={search} />}
  </div>;
}

export default function EventEntryForm({ event, divisions, fixedPlayer, onReview, search, save, entryAccess, onBusy = () => {} }) {
  const [draft, setDraft] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const saving = useRef(false);
  const [team, setTeam] = useState(false), [selected, setPlayer] = useState(null), [partner, setPartner] = useState(null);
  const [divisionId, setDivisionId] = useState(''), [note, setNote] = useState('');
  const [dummyPlayerGrant, setDummyPlayerGrant] = useState(null);
  const { client, expectedUserId, scopeId } = entryAccess || {};
  const canSave = Boolean(save);
  const entryContext = useMemo(() => canSave && client && expectedUserId
    ? { client, eventId: event.id, expectedUserId, scopeId } : null, [canSave, client, event.id, expectedUserId, scopeId]);
  useEffect(() => {
    if (!entryContext) return;
    const controller = new AbortController();
    verifyEventOperationAccess({ ...entryContext, signal: controller.signal })
      .then(() => !controller.signal.aborted && canAddEventDummyPlayers(entryContext.client, entryContext.eventId))
      .then(allowed => { if (allowed && !controller.signal.aborted) setDummyPlayerGrant(entryContext); })
      .catch(() => {});
    return () => controller.abort();
  }, [entryContext]);
  const canAddDummyPlayers = Boolean(entryContext && dummyPlayerGrant === entryContext);
  const player = fixedPlayer || selected;
  const openDivisions = divisions.filter(row => row.is_active !== false);
  const division = openDivisions.find(row => String(row.id) === divisionId)
    || (openDivisions.length === 1 ? openDivisions[0] : null);
  const fee = division?.entry_fee == null ? null : Number(division.entry_fee);
  const validFee = fee !== null && Number.isFinite(fee) && fee >= 0;
  const players = team ? [player, partner] : [player];
  const duplicate = Boolean(team && player?.email && partner?.email
    && (String(player.id) === String(partner.id) || player.email.trim().toLowerCase() === partner.email.trim().toLowerCase()));
  const valid = players.every(row => row?.isDummy ? canAddDummyPlayers && row.name.trim() : row?.email) && !duplicate && division && validFee;
  function review(event) {
    event.preventDefault();
    if (!valid) return;
    const next = {
      players: players.map(row => row.isDummy ? createDummyEventPlayer(row.name) : row),
      division,
      note: note.trim(),
      payment_status: 'pending',
      amountDue: fee * players.length,
    };
    if (save) setDraft(next);
    else onReview(next);
  }
  async function confirm() {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    onBusy(true);
    try {
      const result = await save(draft);
      const links = (result.registrations || []).flatMap((registration, index) => {
        if (isDummyEventPlayerEmail(draft.players[index]?.email)) return [];
        const href = registrationPaymentLink(event, registration);
        return href ? [{ name: draft.players[index].name || draft.players[index].email, href }] : [];
      });
      onReview({ ...draft, saved: true, warnings: result.warnings, links });
    } catch (err) {
      setError(err.message || 'Could not save registration.');
    } finally {
      saving.current = false;
      setBusy(false);
      onBusy(false);
    }
  }
  if (draft) {
    const dummyPermissionMissing = !canAddDummyPlayers && draft.players.some(row => isDummyEventPlayerEmail(row.email));
    return <div className="ap-demo-form">
      <h3>Confirm pending registration</h3>
      <p>{draft.players.map(row => `${row.name || row.email}${isDummyEventPlayerEmail(row.email) ? ' (dummy player)' : ''}`).join(' / ')}</p>
      <p>{draft.division.name} · {money(draft.amountDue)} due</p>
      {draft.note && <p>Note: {draft.note}</p>}
      <p>Payment remains pending.</p>
      {error && <p role="alert">{error} Close and refresh before retrying if the result is uncertain.</p>}
      <div className="ap-player-payment-actions">
        <button className="ap-secondary" disabled={busy || Boolean(error)} onClick={() => setDraft(null)}>Back</button>
        <button className="ap-primary" disabled={busy || Boolean(error) || dummyPermissionMissing} onClick={confirm}>{busy ? 'Saving registrations…' : 'Confirm and add pending'}</button>
      </div>
    </div>;
  }
  return <form className="ap-demo-form" onSubmit={review}>
    <div className="ap-player-payment-actions" role="group" aria-label="Entry type"><button type="button" className={team ? 'ap-secondary' : 'ap-primary'} aria-pressed={!team} onClick={() => setTeam(false)}>Single player</button><button type="button" className={team ? 'ap-primary' : 'ap-secondary'} aria-pressed={team} onClick={() => setTeam(true)}>Full team</button></div>
    <p>Add provisionally with payment pending. Mark paid or complimentary afterwards.</p>
    <div role="group" aria-label="First player">{fixedPlayer
      ? <div className="pp-fixed-player"><strong>{player.name || 'Player #' + player.id}</strong><small>{player.email}</small></div>
      : <EntryPlayerPicker player={player} onSelect={setPlayer} search={search} canAddDummyPlayers={canAddDummyPlayers}/>}</div>
    {team && <div role="group" aria-label="Second player"><h3>Partner</h3><EntryPlayerPicker player={partner} onSelect={setPartner} search={search} canAddDummyPlayers={canAddDummyPlayers}/></div>}
    {duplicate && <p role="alert">Choose two different players for the team.</p>}
    <label>Division<SearchableDropdown required value={division ? String(division.id) : ''} onChange={event => setDivisionId(event.target.value)}>{openDivisions.length !== 1 && <option value="">Select a division</option>}{openDivisions.map(row => <option key={row.id} value={row.id}>{row.name || row.division_name} · {row.entry_fee == null ? 'Fee unavailable' : money(Number(row.entry_fee))}</option>)}</SearchableDropdown></label>
    <section className="ap-entry-payment-summary" role="status" aria-label="Entry payment status">
      <span className="ap-entry-payment-label">Entry status</span>
      <strong>Pending payment{validFee ? ` · ${money(fee * (team ? 2 : 1))} due` : ''}</strong>
      {validFee && team && <span>{money(fee)} per player</span>}
      <p>{division && !validFee ? 'Entry fee is unavailable; check the division setup before continuing.' : !division ? 'Select a division to see the amount due.' : 'After adding, mark each player paid or complimentary from their registration.'}</p>
    </section>
    <label>Note (optional)<textarea value={note} onChange={event => setNote(event.target.value)} maxLength={2000} placeholder="Added for club — will pay later"/></label>
    {!save && <p>Local preview only. Sign in with authorised access to save registrations.</p>}
    <button className="ap-primary" type="submit" disabled={!valid}>Review {team ? 'team' : 'player'} (pending)</button>
  </form>;
}
