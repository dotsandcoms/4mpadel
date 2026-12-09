import { useEffect, useId, useRef, useState } from 'react';
import { archivedIdentityPageSize, confirmArchivedIdentity, listArchivedAwardIdentities,
  reviewArchivedIdentity, searchArchivedAwardPlayers } from './archivedAwardIdentity.js';

const reasons = {
  missing_provider_id: 'Provider identity missing',
  no_match: 'No exact 4M identity match',
  ambiguous_match: 'More than one exact 4M identity match',
  superseded: 'A verified provider match now determines this award',
  other_category: 'A saved decision belongs to a different SAPA Main category',
};

function SlotDetails({ slot }) {
  return <>
    <p><strong>Entry {slot.entryId} · Side {slot.slot}</strong></p>
    {slot.archivedName && <p>Name in the archive · {slot.archivedName}</p>}
    {slot.providerId && <p>RankedIn player ID · {slot.providerId}</p>}
    {slot.providerParticipantId && <p>RankedIn participant ID · {slot.providerParticipantId}</p>}
    <p>Position {slot.position} · {slot.points.toLocaleString()} points</p>
  </>;
}

export default function ArchivedAwardIdentityWorkspace({ client, userId, scopeId, category, edition, source, onBack, onChanged }) {
  const title = useId();
  const playersGroup = useId();
  const heading = useRef(null);
  const operation = useRef(null);
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [inventory, setInventory] = useState(null);
  const [draft, setDraft] = useState(null);
  const [proposal, setProposal] = useState(null);
  const [query, setQuery] = useState('');
  const [players, setPlayers] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const current = inventory?.offset === offset && inventory?.refresh === refresh ? inventory : null;

  const focusHeading = () => requestAnimationFrame(() => heading.current?.focus());
  useEffect(() => {
    heading.current?.focus();
    return () => { operation.current?.abort(); operation.current = null; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted;
    listArchivedAwardIdentities(client, { userId, scopeId, signal: controller.signal, isCurrent }, { source, category, edition, offset })
      .then(page => { if (isCurrent()) setInventory({ offset, refresh, page }); })
      .catch(issue => { if (isCurrent()) setInventory({ offset, refresh, error: issue.message || 'Could not load award identities.' }); });
    return () => controller.abort();
  }, [category, client, edition, offset, refresh, scopeId, source, userId]);

  function openDecision(slot, action) {
    setDraft({ slot, action });
    setProposal(null);
    setQuery('');
    setPlayers(null);
    setChosen(null);
    setReference('');
    setNotice('');
    setError('');
    focusHeading();
  }

  function refreshDecisions(refreshSources) {
    setDraft(null);
    setProposal(null);
    setRefresh(value => value + 1);
    if (refreshSources) onChanged();
    focusHeading();
  }

  async function run(kind) {
    if (operation.current || !draft) return;
    if (kind === 'search' && !query.trim()) return;
    if (kind === 'review' && (!reference.trim() || draft.action === 'assign' && !chosen)) return;
    if (kind === 'confirm' && !proposal) return;
    const controller = new AbortController();
    operation.current = controller;
    const isCurrent = () => operation.current === controller && !controller.signal.aborted;
    const context = { userId, scopeId, signal: controller.signal, isCurrent };
    const target = { ...draft, category, edition, player: chosen, reference: reference.trim() };
    setBusy(kind);
    setError('');
    let timer;
    try {
      const result = await Promise.race([
        kind === 'search' ? searchArchivedAwardPlayers(client, context, query.trim())
          : kind === 'review' ? reviewArchivedIdentity(client, context, target)
            : confirmArchivedIdentity(client, context, { ...target, review: proposal }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('The request timed out. Check the archive before trying again.'));
            controller.abort();
          }, 30_000);
        }),
      ]);
      if (!isCurrent()) return;
      if (kind === 'search') setPlayers(result);
      else if (kind === 'review') { setProposal(result); focusHeading(); }
      else {
        setNotice(result.action === 'assign' ? 'Award identity saved.' : 'Award identity decision revoked.');
        refreshDecisions(true);
      }
    } catch (issue) {
      if (operation.current !== controller) return;
      setError(issue.message || 'The award identity request could not be confirmed.');
      if (kind === 'confirm' || issue.code === '40001' || /account changed/i.test(issue.message || '')) refreshDecisions(true);
    } finally {
      clearTimeout(timer);
      if (operation.current === controller) {
        operation.current = null;
        setBusy(null);
      }
    }
  }

  return <section className="ap-section ap-sapa-panel ap-sapa-award-identity" aria-labelledby={title}>
    <div className="ap-sapa-heading">
      <h2 id={title} ref={heading} tabIndex={-1}>{proposal ? 'Review award identity decision' : draft ? 'Prepare award identity decision' : 'Archived award identities'}</h2>
      <button type="button" className="ap-secondary" disabled={Boolean(busy)} onClick={onBack}>Back to award sources</button>
    </div>
    <p><strong>{source.eventName} · {source.divisionName}</strong></p>
    <p className="ap-sapa-reference">4M event {source.eventId} · {source.divisionId}</p>
    {error && <p className="ap-sapa-error" role="alert">{error}</p>}
    {(busy || notice) && <p role="status">{busy ? { search:'Searching approved 4M profiles…', review:'Checking this exact award slot…', confirm:'Saving the reviewed decision…' }[busy] : notice}</p>}

    {!draft && <>
      <p>Use official evidence to link the exact award slot to an approved public 4M profile.</p>
      {!current && <p role="status">Loading award identities…</p>}
      {current?.error && <><p className="ap-sapa-error" role="alert">{current.error}</p>
        <button type="button" className="ap-secondary" onClick={() => setRefresh(value => value + 1)}>Reload award identities</button></>}
      {current?.page && <>
        {!current.page.rows.length && <p>No award slots need reconciliation or have a saved decision on this page.</p>}
        {current.page.rows.length > 0 && <ul className="ap-sapa-identity-slots" aria-label="Archive award slots">
          {current.page.rows.map(slot => <li key={JSON.stringify([slot.entryId, slot.slot])}>
            <div><SlotDetails slot={slot} /><small>{reasons[slot.reason]}</small>
              {slot.canRevoke && <p>{slot.assignmentEffective ? 'Active assignment' : 'Inactive assignment'}
                {slot.assignment && ` · ${slot.assignment.name} · 4M ID ${slot.assignment.playerId}`}</p>}</div>
            {slot.canRevoke ? <button type="button" className="ap-secondary" onClick={() => openDecision(slot, 'revoke')}>Revoke decision</button>
              : !['superseded', 'other_category'].includes(slot.reason) && <button type="button" className="ap-secondary" onClick={() => openDecision(slot, 'assign')}>Resolve award slot</button>}
          </li>)}
        </ul>}
        {(offset > 0 || current.page.hasMore) && <div className="ap-sapa-pagination">
          <span role="status">Slots {offset + 1}–{offset + current.page.rows.length}</span>
          <button type="button" className="ap-secondary" disabled={!offset} onClick={() => setOffset(offset - archivedIdentityPageSize)}>Previous slots</button>
          <button type="button" className="ap-secondary" disabled={!current.page.hasMore} onClick={() => setOffset(current.page.nextOffset)}>Next slots</button>
        </div>}
      </>}
    </>}

    {draft && <div className="ap-sapa-award-baseline"><SlotDetails slot={draft.slot} /></div>}

    {draft && !proposal && <>
      {draft.action === 'assign' ? <>
        <form className="ap-sapa-award-filter" onSubmit={event => { event.preventDefault(); void run('search'); }}>
          <label>4M player ID or name<input name="archivePlayerQuery" type="search" maxLength={100} value={query} disabled={Boolean(busy)}
            onChange={event => { setQuery(event.target.value); setPlayers(null); setChosen(null); }} /></label>
          <button type="submit" className="ap-secondary" disabled={Boolean(busy) || !query.trim()}>Search approved players</button>
        </form>
        {players && <fieldset className="ap-sapa-identity-players" disabled={Boolean(busy)}>
          <legend>Approved public 4M profiles</legend>
          {players.length ? players.map(player => <label key={player.playerId}>
            <input type="radio" name={playersGroup} checked={chosen?.playerId === player.playerId} onChange={() => setChosen(player)} />
            {player.name} · 4M ID {player.playerId}
          </label>) : <p>No approved public players match this search.</p>}
        </fieldset>}
      </> : <p>Revoking removes the saved identity decision from this exact award slot.</p>}
      <fieldset className="of-fields ap-sapa-fields" disabled={Boolean(busy)}>
        <label className="ap-sapa-wide">{draft.action === 'assign' ? 'Official proof reference' : 'Revocation reason or official reference'}
          <input name="awardIdentityProof" required maxLength={200} value={reference} onChange={event => setReference(event.target.value)} /></label>
      </fieldset>
      <div className="ap-sapa-actions">
        <button type="button" className="ap-secondary" disabled={Boolean(busy)} onClick={() => { setDraft(null); setError(''); focusHeading(); }}>Back to award slots</button>
        <button type="button" className="ap-primary" disabled={Boolean(busy) || !reference.trim() || draft.action === 'assign' && !chosen}
          onClick={() => run('review')}>Review {draft.action === 'assign' ? 'assignment' : 'revocation'}</button>
      </div>
    </>}

    {draft && proposal && <>
      <p><strong>{proposal.action === 'assign' ? 'Assign award identity' : 'Revoke award identity decision'}</strong></p>
      {proposal.player && <p>{proposal.player.name} · 4M ID {proposal.player.playerId}</p>}
      <p className="ap-sapa-reference">Proof reference · {proposal.reference}</p>
      <div className="ap-sapa-actions">
        <button type="button" className="ap-secondary" disabled={Boolean(busy)} onClick={() => { setProposal(null); focusHeading(); }}>Back to editing</button>
        <button type="button" className="ap-primary" disabled={Boolean(busy)} onClick={() => run('confirm')}>
          {proposal.action === 'assign' ? 'Confirm award identity' : 'Confirm revocation'}</button>
      </div>
    </>}
  </section>;
}
