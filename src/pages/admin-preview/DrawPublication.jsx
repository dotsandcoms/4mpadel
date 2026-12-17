import { useEffect, useId, useRef, useState } from 'react';
import './DrawPublication.css';

export function useDrawPublications(request, eventId, onRefresh) {
  const [response, setResponse] = useState(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const current = useRef(null);
  const pending = useRef(false);
  useEffect(() => {
    if (!request) return;
    const scope = { request, eventId };
    setBusy(false);
    current.current = scope;
    const valid = () => current.current === scope;
    request(eventId, null, valid).then(data => {
      if (valid()) setResponse({ ...scope, ...data });
    }).catch(error => {
      if (valid()) setResponse({ ...scope, error: error.message });
    });
    return () => { current.current = null; };
  }, [request, eventId, revision]);

  const result = request && response?.request === request && String(response.eventId) === String(eventId) ? response : null;
  const reload = () => { setResponse(null); setRevision(value => value + 1); };
  const save = async choice => {
    const scope = current.current;
    if (pending.current || !scope || scope.request !== request || !result?.available) return;
    pending.current = true;
    setBusy(true);
    const valid = () => current.current === scope;
    try {
      const data = await request(eventId, choice, valid);
      if (!valid()) return;
      setResponse({ ...scope, ...data, saved: choice.id });
      onRefresh?.();
    } catch (error) {
      if (valid()) setResponse({ ...scope, error: error.message });
      throw error;
    } finally {
      pending.current = false;
      if (valid()) setBusy(false);
    }
  };
  const notice = !request ? null : !result ? <p className="draw-release-note" role="status">Checking saved draws…</p>
    : result.error ? <div className="draw-release-note" role="alert">{result.error} <button type="button" onClick={reload}>Refresh draws</button></div>
    : null;
  return { result, save, notice, busy };
}

function Switch({ label, description, checked, disabled, onChange }) {
  const id = useId();
  return <label className="draw-release-switch">
    <span><strong>{label}</strong><span id={id}>{description}</span></span>
    <input type="checkbox" role="switch" aria-label={label} aria-describedby={id} checked={checked}
      disabled={disabled} onChange={e => onChange(e.target.checked)} />
  </label>;
}

export function DrawPublication({ draw, division, publication, busy, act }) {
  const published = draw.status !== 'draft';
  const [publish, setPublish] = useState(published);
  const [notify, setNotify] = useState(draw.notify);
  const [reviewed, setReviewed] = useState(false);
  const locked = busy || publication.busy || !publication.result.available || !draw.matches;
  const submit = () => {
    const save = () => publication.save({ ...draw, notify });
    if (act) return act(save, published ? 'Player alert settings saved' : 'Draw published');
    // The hook locks the controls and presents any failed or uncertain save.
    return save().catch(() => {});
  };
  if (!published && publication.result.scheduleRequired && !publication.result.scheduleReady) {
    return <p className="draw-release-note" role="status">Save a current private court schedule before publishing this draw.</p>;
  }
  return <fieldset className="draw-release" aria-label={division + ' draw publication'}>
    <Switch label="Publish draw" checked={publish} disabled={locked || published}
      description={published ? 'Published. Players can view this division’s draw in 4M.'
        : 'Make this division’s draw and matchups visible to players in 4M.'}
      onChange={checked => { setPublish(checked); setReviewed(false); if (!checked) setNotify(false); }} />
    <Switch label="Send push notifications" checked={notify} disabled={locked || !publish}
      description="Alert each player once their first match has a public time and confirmed opponents. Include their partner and court if assigned."
      onChange={setNotify} />
    {!publication.result.available ? <p>Make this tournament public and confirm its approval before publishing.</p>
      : !draw.matches ? <p>Save the matchups before publishing.</p>
      : !published && publish && <>
        {draw.pairings?.length > 0 && <details>
          <summary>Review matchups ({draw.matches})</summary>
          <ol>{draw.pairings.map((pair, i) => <li key={i}>{pair.round} · {pair.one || (pair.bye ? 'Bye' : 'To be confirmed')} vs {pair.two || (pair.bye ? 'Bye' : 'To be confirmed')}</li>)}</ol>
        </details>}
        <label className="draw-release-review"><input type="checkbox" checked={reviewed} disabled={locked}
          onChange={e => setReviewed(e.target.checked)} /> I’ve checked the players and matchups.</label>
        <p>{draw.format === 'americano' ? 'Publishing also releases any saved rotation times and courts.' : 'Private court times stay hidden until you publish the schedule.'}</p>
      </>}
    {publish && (!published || notify !== draw.notify) && <div>
      <button type="button" className={act ? 'tm-button primary' : 'ap-primary'}
        disabled={locked || (!published && !reviewed)} onClick={submit}>
        {publication.busy ? 'Saving…' : published ? 'Save notification settings' : notify ? 'Publish and notify players' : 'Publish draw'}
      </button>
    </div>}
    {publication.result.saved === draw.id && <p role="status">Saved. {draw.notify ? 'First match alerts are on.' : 'First match alerts are off.'}</p>}
  </fieldset>;
}

export function TournamentDrawPublication({ client, data, draw, division, busy, act }) {
  const publication = useDrawPublications(client.drawPublication, data.event.id);
  if (publication.notice) return publication.notice;
  const saved = publication.result?.draws.find(item => item.id === draw.id && item.division_id === division.id);
  if (!saved || saved.status !== draw.status || Date.parse(saved.updated_at) !== Date.parse(draw.updated_at)) {
    return <p role="alert">Refresh the tournament to review the latest draw.</p>;
  }
  return <DrawPublication key={saved.review} draw={saved} division={division.name} publication={publication} busy={busy} act={act} />;
}
