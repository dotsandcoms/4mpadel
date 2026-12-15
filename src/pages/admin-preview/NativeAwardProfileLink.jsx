import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import EventPlayerSearch from './EventPlayerSearch.jsx';
import {
  confirmNativeAwardProfileLink, listNativeAwardProfileSlots, nativeAwardProfileReasonLimit, nativeAwardProfileSearchLimit,
  reviewNativeAwardProfileLink, searchNativeAwardProfilePlayers,
} from './nativeAwardProfileLink.js';

export default function NativeAwardProfileLink({ client, event, draw, userId, scopeId, missing, onLinked, onReload }) {
  const id = useId();
  const heading = useRef(null);
  const pending = useRef(null);
  const [inventory, setInventory] = useState(null);
  const [slot, setSlot] = useState(null);
  const [player, setPlayer] = useState(null);
  const [reason, setReason] = useState('');
  const [review, setReview] = useState(null);
  const [failure, setFailure] = useState(null);
  const [step, setStep] = useState(null);
  const access = useMemo(() => ({ client, event, draw, expectedUserId: userId, scopeId }),
    [client, event, draw, userId, scopeId]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const slots = await listNativeAwardProfileSlots(access, missing, signal);
        if (!signal.aborted) setInventory({ access, missing, slots });
      } catch (error) {
        if (!signal.aborted) setInventory({ access, missing, error: error.message });
      }
    }
    void load();
    return () => {
      controller.abort();
      pending.current?.abort();
      pending.current = null;
    };
  }, [access, missing]);

  const search = useCallback((query, signal) => searchNativeAwardProfilePlayers(access, slot, query, signal), [access, slot]);
  const currentInventory = inventory?.access === access && inventory.missing === missing ? inventory : null;
  const selected = currentInventory?.slots?.includes(slot) ? slot : null;
  const focusHeading = () => requestAnimationFrame(() => heading.current?.focus());
  const open = choice => {
    setSlot(choice);
    setPlayer(null);
    setReason('');
    setReview(null);
    setFailure(null);
    focusHeading();
  };

  async function run(confirming) {
    if (pending.current || !selected || (confirming ? !review : !player || !reason.trim())) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setStep(confirming ? 'confirm' : 'review');
    setFailure(null);
    try {
      if (confirming) {
        await confirmNativeAwardProfileLink(access, review, signal);
        if (!signal.aborted) onLinked();
      } else {
        const result = await reviewNativeAwardProfileLink(access, selected, player, reason, signal);
        if (!signal.aborted) {
          setReview(result);
          focusHeading();
        }
      }
    } catch (error) {
      if (!signal.aborted) setFailure({ message: error.message, confirming });
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setStep(null);
      }
    }
  }

  const busy = step !== null;
  const canEdit = !busy && !failure?.confirming;
  const headingText = review ? 'Review profile link' : selected ? 'Link a 4M profile' : 'Profiles needed for points';

  return <section className="ap-draw-announcements" aria-labelledby={id}>
    <h4 id={id} ref={heading} tabIndex={-1}>{headingText}</h4>
    {!currentInventory && <p role="status">Checking which players need a profile…</p>}
    {currentInventory?.error && <><p role="alert">{currentInventory.error}</p>
      <div><button type="button" className="ap-secondary" onClick={onReload}>Reload points review</button></div></>}
    {currentInventory?.slots?.length === 0 && <div>
      <p>No profile links are available for this draw.</p>
      <button type="button" className="ap-secondary" onClick={onReload}>Reload points review</button>
    </div>}
    {!selected && currentInventory?.slots?.length > 0 && <ul className="ap-native-court-review">
      {currentInventory.slots.map(item => <li key={item.entryId + ':' + item.side}>
        <strong>{item.playerName}</strong><p>{item.teamName} · Player {item.side}</p>
        <button type="button" className="ap-secondary" onClick={() => open(item)}
          aria-label={`Link profile for ${item.playerName}, ${item.teamName}, player ${item.side}`}>Link profile</button>
      </li>)}
    </ul>}
    {selected && <div className="ap-payment-person">
      <strong>{selected.playerName}</strong><span>{selected.teamName} · Player {selected.side}</span>
    </div>}
    {selected && !review && <>
      <EventPlayerSearch selected={player} onSelect={choice => { setPlayer(choice); setFailure(null); }}
        search={search} disabled={busy} maxLength={nativeAwardProfileSearchLimit} placeholder="Search by name, email or 4M player ID…" />
      <label>Reason for linking
        <textarea value={reason} onChange={change => { setReason(change.target.value); setFailure(null); }}
          maxLength={nativeAwardProfileReasonLimit} disabled={busy} />
      </label>
    </>}
    {selected && review && <>
      <div className="ap-payment-person"><strong>{review.player.name}</strong><span>{review.player.displayDetail}</span></div>
      <p><strong>Reason for linking</strong><br />{review.reason}</p>
      <p>This attaches the completed result to the selected profile. You’ll review the points afterwards.</p>
    </>}
    {step && <p role="status">{step === 'confirm' ? 'Linking the profile…' : 'Checking the player and entry…'}</p>}
    {failure && <p role="alert">{failure.message}</p>}
    {selected && <div className="ap-modal-actions">
      {failure?.confirming ? <button type="button" className="ap-secondary" onClick={onReload}>Reload points review</button>
        : review ? <>
          <button type="button" className="ap-secondary" disabled={!canEdit} onClick={() => { setReview(null); focusHeading(); }}>Back</button>
          <button type="button" className="ap-primary" disabled={!canEdit} onClick={() => run(true)}>Confirm profile link</button>
        </> : <>
          <button type="button" className="ap-secondary" disabled={busy} onClick={() => open(null)}>Back to players</button>
          <button type="button" className="ap-primary" disabled={busy || !player || !reason.trim()} onClick={() => run(false)}>Review profile link</button>
        </>}
    </div>}
  </section>;
}
