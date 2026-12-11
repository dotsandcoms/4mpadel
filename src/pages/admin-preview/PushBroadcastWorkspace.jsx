import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import SearchableDropdown from '../../components/SearchableDropdown';
import { Dialog } from './PlayersWorkspace';
import { PUSH_DESTINATIONS, PUSH_EVENT_SECTIONS, pushAudience, pushMessage, pushHistoryDate, pushBroadcastRead, previewPushAudience, searchPushPlayers, pushBroadcastHistory, reviewPushTest, queuePushBroadcast } from './pushBroadcastData.js';
import { eventContext } from './communicationEvent.js';
import './PushBroadcastWorkspace.css';

// Remount the controller for client/identity/scope changes: old async work cannot
// publish data into a different account, even when a transport ignores abort.
let generation=0;
const historyStatuses = [
  ['pending', 'Pending'],
  ['sent', 'Provider accepted'],
  ['skipped', 'Skipped'],
  ['failed', 'Failed'],
];

function PushHistory({ history, page, onPage, onRefresh }) {
  return <section className="ap-push-history-panel">
    <details>
      <summary className="ap-push-history-heading">
        <h2>
          <span className="ap-push-history-heading-label">
            Broadcast history
            {history.total !== undefined && <span className="ap-push-history-count">
              {history.total.toLocaleString('en-ZA')} {history.total === 1 ? 'broadcast' : 'broadcasts'}
            </span>}
          </span>
          <span className="ap-push-history-toggle" aria-hidden="true">
            <span className="ap-push-history-show">Show history</span>
            <span className="ap-push-history-hide">Hide history</span>
            <ChevronDown size={18} />
          </span>
        </h2>
      </summary>
      {history.loading && !history.items && <p role="status">Loading history…</p>}
      {history.error && <p role="alert">{history.error}</p>}
      {history.items?.length === 0 && <p>No broadcasts have been recorded.</p>}
      {history.items?.length > 0 && <ul className="ap-push-history">
        {history.items.map(item => {
          const activeStatuses = historyStatuses.filter(([key]) => item[key] > 0);
          return <li key={item.id}>
            <details className="ap-push-history-item">
              <summary className="ap-push-history-row">
                <span className="ap-push-history-identity">
                  <strong>{item.title}</strong>
                  <span className="ap-push-history-preview">{item.body}</span>
                  <span className="ap-push-history-meta">
                    <time dateTime={item.created_at}>{pushHistoryDate(item.created_at)} SAST</time>
                    <span>{item.recipient_count} {item.recipient_count === 1 ? 'recipient' : 'recipients'}</span>
                  </span>
                </span>
                <span className="ap-push-history-statuses">
                  {activeStatuses.length ? activeStatuses.map(([key, label]) =>
                    <span className={`ap-push-history-status is-${key}`} key={key}>{item[key]} {label.toLowerCase()}</span>)
                    : <span className="ap-push-history-status">No delivery activity</span>}
                </span>
                <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <div className="ap-push-history-detail">
                <div><h3>Message</h3><p>{item.body}</p></div>
                <div>
                  <h3>Delivery breakdown</h3>
                  <dl>{historyStatuses.map(([key, label]) =>
                    <div key={key}><dt>{label}</dt><dd>{item[key]}</dd></div>)}</dl>
                </div>
              </div>
            </details>
          </li>;
        })}
      </ul>}
      <nav className="ap-comms-actions" aria-label="Broadcast history pages">
        <button className="ap-secondary" type="button" disabled={history.loading || !history.page || history.page <= 1}
          onClick={() => onPage(history.page - 1)}>Previous</button>
        <span>{history.page || page} of {history.pages || 1}</span>
        <button className="ap-secondary" type="button" disabled={history.loading || !history.page || history.page >= history.pages}
          onClick={() => onPage(history.page + 1)}>Next</button>
        <button className="ap-secondary" type="button" disabled={history.loading} onClick={onRefresh}>
          {history.loading && history.items ? 'Refreshing history…' : 'Refresh history'}
        </button>
      </nav>
      <p className="ap-push-history-note">Provider accepted means the push service accepted the notification. Opens are untracked.</p>
    </details>
  </section>;
}

export default function PushBroadcastWorkspace(props) {
  const { search } = useLocation();
  const hasEventContext = new URLSearchParams(search).has('event');
  const initialEventId = eventContext(search);
  const context=useMemo(()=>({key:++generation,client:props.client,userId:props.session?.user?.id,email:props.session?.user?.email,scopeId:props.scopeId}),[props.client,props.session?.user?.id,props.session?.user?.email,props.scopeId]);
  return <PushController key={[context.key, hasEventContext, initialEventId].join(":")} {...props} hasEventContext={hasEventContext} initialEventId={initialEventId}/>;
}
function PushController({client,session,scopeId='all',refreshRevision=0,hasEventContext,initialEventId}) {
  const [catalog,setCatalog]=useState({loading:true}),[history,setHistory]=useState({loading:true});
  const [historyPage,setHistoryPage]=useState(1),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
  const pending=useRef(null),request=useRef(null);
  useEffect(() => () => pending.current?.abort(), []);
  const [chosenEventIds,setChosenEventIds]=useState(null),[players,setPlayers]=useState([]),[payment,setPayment]=useState('all'),[partner,setPartner]=useState('all'),[excluded,setExcluded]=useState([]);
  const linkedEventId = catalog.rows?.find(event => String(event.id) === initialEventId)?.id;
  // An explicit selection, including clearing the list, takes precedence over the incoming link.
  const eventIds = useMemo(() => chosenEventIds ?? (linkedEventId ? [linkedEventId] : []), [chosenEventIds, linkedEventId]);
  const eventHandoffUnresolved = hasEventContext && chosenEventIds === null && !linkedEventId;
  const [query,setQuery]=useState(''),[results,setResults]=useState({rows:[]}),[audience,setAudience]=useState({}),[revision,setRevision]=useState(0);
  const [title,setTitle]=useState(''),[body,setBody]=useState(''),[path,setPath]=useState('/calendar'),[review,setReview]=useState(null),[error,setError]=useState(''),[recipientSearch,setRecipientSearch]=useState('');
  const options=useMemo(()=>({client,userId:session?.user?.id,expectedEmail:session?.user?.email,scopeId}),[client,session?.user?.id,session?.user?.email,scopeId]);
  const selection=useMemo(()=>pushAudience({eventIds,playerIds:players.map(p=>p.id),payment,partner,excluded}),[eventIds,players,payment,partner,excluded]);
  const key=JSON.stringify(selection), current=!eventHandoffUnresolved&&audience.key===key?audience.data:null;
  useEffect(()=>{
    const abort=new AbortController(); const opts={...options,signal:abort.signal};
    queueMicrotask(()=>{if(!abort.signal.aborted){setCatalog({loading:true});}});
    const timer=setTimeout(()=>{abort.abort();setCatalog({error:'Loading timed out. Refresh to retry.'});},20000);
    pushBroadcastRead(opts,'admin_push_broadcast_events').then(rows=>{
      if(!abort.signal.aborted)setCatalog({rows:[...rows].sort((a,b)=>String(a.start_date||'9999').localeCompare(String(b.start_date||'9999')))});
    }).catch(e=>{if(!abort.signal.aborted)setCatalog({error:e.message});}).finally(()=>clearTimeout(timer));
    return()=>{abort.abort();clearTimeout(timer);};
  },[options,revision,refreshRevision]);
  useEffect(() => {
    const abort = new AbortController();
    queueMicrotask(() => {
      if (abort.signal.aborted) return;
      setHistory(current => current.page === historyPage
        ? { ...current, loading: true, error: undefined }
        : { loading: true });
    });
    const timer = setTimeout(() => { abort.abort(); setHistory({ error: 'History loading timed out. Refresh to retry.' }); }, 20000);
    pushBroadcastHistory({ ...options, signal: abort.signal }, historyPage)
      .then(data => { if (!abort.signal.aborted) setHistory(data); })
      .catch(error => { if (!abort.signal.aborted) setHistory({ error: error.message }); }).finally(() => clearTimeout(timer));
    return () => { abort.abort(); clearTimeout(timer); };
  }, [options, historyPage, revision, refreshRevision]);
  useEffect(()=>{
    const abort=new AbortController();queueMicrotask(()=>{if(!abort.signal.aborted)setResults({rows:[],loading:query.trim().length>=2});});
    let timeout;
    const timer=setTimeout(()=>{
      timeout=setTimeout(()=>{abort.abort();setResults({rows:[],error:'Search timed out. Change the search to retry.'});},20000);
      searchPushPlayers({...options,signal:abort.signal},query).then(rows=>{if(!abort.signal.aborted)setResults({rows});}).catch(e=>{if(!abort.signal.aborted)setResults({rows:[],error:e.message});}).finally(()=>clearTimeout(timeout));
    },250);
    return()=>{abort.abort();clearTimeout(timer);clearTimeout(timeout);};
  },[options,query]);
  useEffect(()=>{
    if (eventHandoffUnresolved) return;
    const abort=new AbortController();queueMicrotask(()=>{if(!abort.signal.aborted){setAudience({loading:true});setReview(null);}});
    const timer=setTimeout(()=>{abort.abort();setAudience({error:'Audience loading timed out. Refresh to retry.'});},20000);
    previewPushAudience({...options,signal:abort.signal},selection).then(data=>{if(!abort.signal.aborted)setAudience({key,data});}).catch(e=>{if(!abort.signal.aborted)setAudience({error:e.message});}).finally(()=>clearTimeout(timer));
    return()=>{abort.abort();clearTimeout(timer);};
  },[options,selection,key,revision,refreshRevision,eventHandoffUnresolved]);
  const events=catalog.rows||[], visible=(current?.recipients||[]).filter(p=>`${p.name} ${p.email}`.toLowerCase().includes(recipientSearch.toLowerCase()));
  const [destination,queryView]=path.split('?tab=');
  const changeDestination=value=>{setPath(value);setReview(null);};
  const buildReview=()=>{
    try { const message=pushMessage({title,body,path}); if(!current?.ready)throw Error('Preview an audience with at least one push-enabled recipient.');if(current.total>10000)throw Error('Limit broadcasts to 10,000 recipients.');setReview({kind:'broadcast', message, selection, audience:current});setError(''); }
    catch(e){setError(e.message);}
  };
  const buildTestReview=async()=>{
    if(pending.current)return;
    const abort=new AbortController();
    pending.current=abort;setBusy(true);setError('');setStatus('');
    try {
      pushMessage({title,body,path});
      const result=await reviewPushTest({...options,signal:abort.signal},{title,body,path});
      if(!abort.signal.aborted)setReview(result);
    } catch(issue){if(!abort.signal.aborted)setError(issue.message);}
    finally{if(!abort.signal.aborted)setBusy(false);pending.current=null;}
  };
  const send=async()=>{
    if(!review||pending.current||eventHandoffUnresolved)return;
    const snapshot=review, signature=JSON.stringify([snapshot.kind,snapshot.message,snapshot.selection]);
    if(request.current?.signature!==signature)request.current={signature,id:crypto.randomUUID()};
    const abort=new AbortController();
    pending.current=abort;setBusy(true);setError('');setStatus('');
    try{
      const result=await queuePushBroadcast({...options,signal:abort.signal},{...snapshot,requestId:request.current.id});
      if(abort.signal.aborted)return;
      request.current=null;setReview(null);setStatus(snapshot.kind==='test'?'Test notification queued for your account.':`Broadcast queued for ${result.queued} player${result.queued===1?'':'s'}.`);
      if(snapshot.kind==='broadcast'){setTitle('');setBody('');}
      setHistoryPage(1);setRevision(value=>value+1);
    }catch(issue){if(!abort.signal.aborted)setError(issue.message);}
    finally{if(!abort.signal.aborted)setBusy(false);pending.current=null;}
  };
  return <div className="ap-push-workspace">
    <header><div><h1>Push broadcasts</h1><p>Send app notifications to event entrants, published league rosters and individual players.</p></div><button className="ap-secondary" onClick={()=>setRevision(v=>v+1)}>Refresh</button></header>
    <fieldset className="ap-push-columns" disabled={busy}><div>
      <section><h2>Choose recipients</h2><p>Combine lists without duplicate messages. Audience membership and availability are resolved by the server.</p>
        <label>Find individual players<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search name or email…" autoComplete="off"/></label>
        {query.trim().length<2&&<p>Type at least 2 characters to search.</p>}{results.loading&&<p role="status">Searching players…</p>}{results.error&&<p role="alert">{results.error}</p>}
        {query.trim().length>=2&&!results.loading&&!results.error&&!results.rows.length&&<p>No matching players.</p>}
        <ul className="ap-push-list">{results.rows.map(player=><li key={player.id}><span><b>{player.name||'Player'}</b><small>{player.email}</small></span><button className="ap-secondary" disabled={players.some(p=>p.id===player.id)||players.length>=1000} onClick={()=>setPlayers(old=>[...old,player])}>Add</button></li>)}</ul>
        {players.length>0&&<ul className="ap-push-selected">{players.map(player=><li key={player.id}>{player.name||player.email}<button aria-label={`Remove ${player.name||player.email}`} onClick={()=>setPlayers(old=>old.filter(p=>p.id!==player.id))}>×</button></li>)}</ul>}
        <label>Add an event list<SearchableDropdown value="" disabled={catalog.loading||!!catalog.error||eventIds.length>=100} onChange={e=>{const id=Number(e.target.value);if(events.some(event => event.id === id)&&!eventIds.includes(id))setChosenEventIds([...eventIds,id]);}}><option value="">Search and select an event</option>{events.map(event=><option key={event.id} value={event.id} disabled={eventIds.includes(Number(event.id))}>{event.event_name} · {event.start_date||'Date not set'}</option>)}</SearchableDropdown></label>
        {catalog.loading&&<p role="status">Loading events…</p>}{catalog.error&&<p role="alert">{catalog.error}</p>}
        {eventHandoffUnresolved && (!initialEventId || !catalog.loading) && <>
          <p role="alert">The linked event is unavailable for push broadcasts.</p>
          <button className="ap-secondary" type="button" onClick={() => setChosenEventIds([])}>Choose other recipients</button>
        </>}
        <ul className="ap-push-selected">{eventIds.map(id=><li key={id}>{events.find(e=>Number(e.id)===id)?.event_name||`Event ${id}`}<button aria-label={`Remove event ${id}`} onClick={()=>setChosenEventIds(eventIds.filter(value=>value!==id))}>×</button></li>)}</ul>
        <div className="ap-push-fields"><label>Payment status<SearchableDropdown value={payment} onChange={e=>setPayment(e.target.value)}><option value="all">All payments</option><option value="paid">Paid</option><option value="pending">Pending / unpaid</option></SearchableDropdown></label><label>Partner status<SearchableDropdown value={partner} onChange={e=>setPartner(e.target.value)}><option value="all">All entries</option><option value="has_partner">Has a partner</option><option value="solo">Solo / no partner</option></SearchableDropdown></label></div>
        {(payment!=='all'||partner!=='all')&&<p>Payment and partner filters cover site registrations. For league rosters and RankedIn lists, select All payments and All entries. Individual selections are always included.</p>}
      </section>
      <section><h2>Notification message</h2><label>Title<input value={title} maxLength={80} onChange={e=>{setTitle(e.target.value);setReview(null);}}/></label><label>Message<textarea rows={4} value={body} maxLength={500} onChange={e=>{setBody(e.target.value);setReview(null);}}/></label><small>{title.length}/80 title · {body.length}/500 message</small>
        <label>Open when tapped<SearchableDropdown value={destination} onChange={e=>changeDestination(e.target.value)}>{PUSH_DESTINATIONS.map(([value,label])=><option key={value} value={value}>{label}</option>)}<optgroup label="Event destination">{events.map(event=><option key={event.id} value={`/events/${event.id}`}>{event.event_name}</option>)}</optgroup></SearchableDropdown></label>
        {destination.startsWith('/events/')&&<label>Open event section<SearchableDropdown value={queryView||''} onChange={e=>changeDestination(e.target.value?`${destination}?tab=${e.target.value}`:destination)}>
          {PUSH_EVENT_SECTIONS.map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </SearchableDropdown></label>}
        <p>Choose a published event that players can open in the app.</p>
      </section>
    </div><aside><section><h2>Notification preview</h2><div className="ap-push-notification"><small>4M Padel · now</small><h3>{title||'Your notification title'}</h3><p>{body||'Your message will appear here.'}</p></div><button type="button" className="ap-secondary" disabled={busy||eventHandoffUnresolved||!title.trim()||!body.trim()} onClick={buildTestReview}>Review test to me</button></section>
      <section><h2>Audience preview</h2>{audience.loading&&<p role="status">Updating audience…</p>}{audience.error&&<p role="alert">{audience.error}</p>}{current&&<><dl>{[['ready','Can receive push'],['total','Selected players'],['disabled','Push disabled'],['no_device','No app device']].map(([name,label])=><div key={name}><dt>{label}</dt><dd>{current[name]}</dd></div>)}</dl><details><summary>Review all recipients</summary><label>Find a recipient<input value={recipientSearch} onChange={e=>setRecipientSearch(e.target.value)} placeholder="Name or email…"/></label><ul className="ap-push-list ap-push-recipients">{visible.map(person=><li key={person.email}><span><b>{person.name}</b><small>{person.email}</small><small>{({ready:'Push available',disabled:'Push disabled',no_device:'No app device'})[person.availability]}</small></span><button className="ap-secondary" onClick={()=>setExcluded(old=>[...old,person.email])}>Exclude</button></li>)}</ul></details></>}
        {excluded.length>0&&<button className="ap-secondary" onClick={()=>setExcluded([])}>Restore {excluded.length} excluded recipients</button>}
        <p>Push respects notification preferences and quiet hours. Selected recipients also receive an app-inbox entry.</p>
        {error&&!review&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}<button className="ap-primary" disabled={!current?.ready||audience.loading||busy} onClick={buildReview}>Review broadcast</button>
      </section></aside></fieldset>
    <PushHistory history={history} page={historyPage} onPage={setHistoryPage} onRefresh={() => setRevision(value => value + 1)} />
    {review&&!eventHandoffUnresolved&&<Dialog title={review.kind==='test'?'Review test notification':'Review push broadcast'} kicker="Push broadcasts" busy={busy} onClose={()=>{if(!busy)setReview(null);}}>
      <div className="ap-push-review">
        <h3>{review.message.p_title}</h3><p>{review.message.p_body}</p>
        <dl><div><dt>Destination</dt><dd>{review.message.p_path}</dd></div><div><dt>Push recipients</dt><dd>{review.audience.ready}</dd></div><div><dt>App inbox recipients</dt><dd>{review.audience.total}</dd></div></dl>
        {error&&<p role="alert">{error}</p>}
        <div className="ap-comms-actions">
          <button className="ap-secondary" type="button" disabled={busy} onClick={()=>setReview(null)}>Back to draft</button>
          <button className="ap-primary" type="button" disabled={busy} onClick={send}>{busy?'Queuing…':review.kind==='test'?'Send test to me':'Send push notification'}</button>
        </div>
      </div>
    </Dialog>}
  </div>;
}
