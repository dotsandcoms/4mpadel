import { RecordTour } from './AdminTour.jsx';
import RecordTable from './RecordTable.jsx';
import { useTableSort } from './useTableSort.jsx';
import PendingTabCount from './PendingTabCount.jsx';
import { decisionCount, pendingProfiles } from './adminReviewData.js';
import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import { CalendarDays, ExternalLink, Landmark, Settings2, SquarePen, Users } from 'lucide-react';
import SearchableDropdown from '../../components/SearchableDropdown';
import RecordLoading from './RecordLoading';
import {ENTITY_FIELDS,loadEntities,saveEntityProfile,entityPatch,entityEqual,loadEntityRelated,loadOrganisationRejectionFeedback,createFederation,federationSlug} from './organisationFederationData';
import {useEventOperation} from './useEventOperation';
import FederationProfileFields from './FederationProfileFields';
import FederationMembersDialog from './FederationMembersDialog.jsx';
import FederationOrganisationLinks from './FederationOrganisationLinks.jsx';
import EntityProfileOverview, { EntityProfileHeader, LinkedRecords, ProfileStatus, ProfileSummary } from './EntityProfileOverview.jsx';
import OrganisationProfileFields, { ProfileImageUpload } from './OrganisationProfileFields.jsx';
import OrganisationRecordDialog from './OrganisationRecordDialog.jsx';
import OrganisationRelationships from './OrganisationRelationships.jsx';
import { organisationRecordsAvailable } from './organisationRecords.js';
import { previousSponsorLogo, removeSponsorMedia, sponsorFileIndex } from './organisationSponsorMedia.js';
import { organisationLabels } from './organisationProfileFields.js';
import EntityProfileReviewValue from './EntityProfileReviewValue';
import EntityDecisionPanel from './EntityDecisionPanel';
import './EventPaymentDialog.css';
import './OrganisationFederationWorkspace.css';
import { canOpenOrganisationHostEvents } from './organisationHostEvents.js';
import { canRespondToSapaHostAgreement } from './sapaHostAgreementNavigation.js';

const OrganisationHostEventsWorkspace = lazy(() => import('./OrganisationHostEventsWorkspace.jsx'));
const OrganisationActivityLog = lazy(() => import('./OrganisationActivityLog.jsx'));
const SapaMainPublicationWorkspace = lazy(() => import('./SapaMainPublicationWorkspace.jsx'));

const safeMedia=value=>{try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)?url.href:undefined;}catch{return undefined;}};
const labels={...organisationLabels,status:'Publishing status',verified:'Verified federation',is_national_governing_body:'National governing body',socials:'Social links',personnel:'Personnel',committees:'Committees',name:'Name',short_name:'Short name',slug:'Public page slug',about:'About',website_url:'Website',brand_color:'Brand colour',contact_email:'Contact email',contact_phone:'Contact phone',whatsapp_number:'WhatsApp number',logo_url:'Logo URL',cover_image_url:'Cover image URL',rankedin_events_org_id:'RankedIn events organisation ID',rankedin_rankings_org_id:'RankedIn rankings organisation ID'};
export default function OrganisationFederationWorkspace({kind,client,session,permissions,scopeId='all',refreshRevision=0,onOpenPayouts,queue,onReviewed}){
  const [reload,setReload]=useState(0),userId=session?.user?.id;
  const [identity,setIdentity]=useState({kind,client,userId,scopeId,refreshRevision,reload,key:0});
  if(identity.kind!==kind||identity.client!==client||identity.userId!==userId||identity.scopeId!==scopeId||identity.refreshRevision!==refreshRevision||identity.reload!==reload){setIdentity({kind,client,userId,scopeId,refreshRevision,reload,key:identity.key+1});return null;}
  return <Directory key={identity.key} {...{kind,client,session,permissions,scopeId,setReload,onOpenPayouts,queue,onReviewed}}/>;
}
function Directory({kind,client,session,permissions,scopeId,setReload,onOpenPayouts,queue:liveQueue,onReviewed}){
  const [data,setData]=useState(null),[error,setError]=useState(''),[query,setQuery]=useState(''),[status,setStatus]=useState(''),[selected,setSelected]=useState(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const [newFederation,setNewFederation]=useState(null);
  const table = useTableSort([
    ['Name', 'name'], ['Contact', row => [row.contact_email, row.contact_phone]], ['Status', 'status'], ['Profile'],
  ]);
  useEffect(()=>{const controller=new AbortController();const timer=setTimeout(()=>{controller.abort();setError('Loading timed out. Reload records to try again.');},30000);loadEntities(client,kind,{userId:session?.user?.id,scopeId,signal:controller.signal}).then(value=>{if(!controller.signal.aborted)setData(value);}).catch(err=>{if(!controller.signal.aborted)setError(err.message);}).finally(()=>clearTimeout(timer));return()=>{clearTimeout(timer);controller.abort();};},[client,kind,session?.user?.id,scopeId]);
  const [canManageRecords,setCanManageRecords]=useState(false),[recordDialog,setRecordDialog]=useState(null);
  const [hostOrganisation,setHostOrganisation]=useState(null);
  const [activityOpen,setActivityOpen]=useState(false);
  const [rankingsOpen,setRankingsOpen]=useState(false);
  const rankingTrigger=useRef(null);
  const federationCreateTrigger=useRef(null);
  const userId=session?.user?.id;
  const platformOrganisations=kind==='organisations'&&scopeId==='all'&&data?.superAdmin===true;
  const platformFederations=kind==='federations'&&scopeId==='all'&&data?.superAdmin===true;
  useEffect(()=>{
    if(!platformOrganisations)return;
    const controller=new AbortController();
    organisationRecordsAvailable(client,{userId,scopeId,signal:controller.signal})
      .then(value=>{if(!controller.signal.aborted)setCanManageRecords(value);})
      .catch(()=>{if(!controller.signal.aborted)setCanManageRecords(false);});
    return ()=>controller.abort();
  },[client,platformOrganisations,scopeId,userId]);
  // Inbox polling must not unmount a review while someone is entering feedback.
  const [heldQueue, setHeldQueue] = useState(null);
  const queue = heldQueue ?? liveQueue;
  const canReview = (platformOrganisations || platformFederations) && Boolean(queue);
  const [requestRevision, setRequestRevision] = useState(0);
  const noticeRef = useRef(null);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [snapshot, setSnapshot] = useState(null);
  const reviewKey = canReview && queue.total > 0 ? `${queue.revision}:${requestRevision}` : null;
  useEffect(() => {
    if (!reviewKey) return;
    const controller = new AbortController();
    pendingProfiles(client, kind, controller.signal).then(profiles => {
      if (!controller.signal.aborted) setSnapshot({ key: reviewKey, profiles });
    }).catch(() => {
      if (!controller.signal.aborted) setSnapshot({ key: reviewKey, error: true });
    });
    return () => controller.abort();
  }, [client, kind, reviewKey]);
  const current = reviewKey && snapshot?.key === reviewKey ? snapshot : null;
  const pending = current?.profiles;
  const reviewing = canReview && pendingOnly;
  const federationQueue = platformFederations && reviewing;
  const openRecordAction=(mode,organisation)=>{setSelected(null);setRecordDialog({mode,organisation});};
  const canOpenHost = organisation => kind === 'organisations' && canOpenOrganisationHostEvents(organisation, {
    scopeId, userId, superAdmin:data?.superAdmin, editableIds:data?.editableIds,
  });
  const openHost = () => { setHostOrganisation(selected); setSelected(null); };
  if (hostOrganisation && canOpenHost(hostOrganisation)) return <Suspense fallback={<RecordLoading label="Loading host events…"/>}>
    <OrganisationHostEventsWorkspace client={client} session={session} scopeId={scopeId} organisation={hostOrganisation} onBack={() => setHostOrganisation(null)}/>
  </Suspense>;
  if (rankingsOpen && platformFederations) return <Suspense fallback={<RecordLoading label="Opening Ranking editions…"/>}>
    <SapaMainPublicationWorkspace client={client} session={session} scopeId={scopeId} onBack={() => {
      setRankingsOpen(false);
      requestAnimationFrame(() => rankingTrigger.current?.focus());
    }}/>
  </Suspense>;
  const title=kind==='organisations'?'Organisations':'Federations';
  const rows=(data?.rows||[]).filter(row=>(!reviewing||pending?.has(String(row.id)))&&(!status||row.status===status)&&[row.name,row.short_name,row.contact_email].some(value=>String(value||'').toLowerCase().includes(query.toLowerCase())));
  const decisionSaved = result => {
    setHeldQueue(null);
    onReviewed?.();
    setNotice(result.message);
    if (federationQueue && !selected) requestAnimationFrame(() => noticeRef.current?.focus());
    if (kind === 'organisations' && result.action === 'application') {
      setData(current => ({...current, rows: current.rows.map(row => String(row.id) === String(result.targetId)
        ? {...row, status: result.status} : row)}));
    }
  };
  return <div className="of-workspace"><header className="ap-page-heading"><div><p className="ap-kicker">Administration</p><h1>{title}</h1>
    <p className="ap-lede">{federationQueue ? 'Review event sanctions and amendments by federation.'
      : `Profiles and contact details from the existing ${title.toLowerCase()} register.`}</p></div><div className="ap-heading-actions">
    {platformFederations&&<><button ref={federationCreateTrigger} type="button" className="ap-primary" disabled={busy} onClick={()=>setNewFederation({id:crypto.randomUUID(),status:'draft',brand_color:'#1B5E3B'})}>Create federation</button>
      <button ref={rankingTrigger} type="button" className="ap-secondary" disabled={busy} onClick={()=>setRankingsOpen(true)}>Ranking editions</button></>}
    {platformOrganisations&&canManageRecords&&<button type="button" className="ap-primary" disabled={busy} onClick={()=>openRecordAction('create',null)}>Create organisation</button>}
    {platformOrganisations&&<button type="button" className="ap-secondary" disabled={busy} onClick={()=>setActivityOpen(true)}>Activity log</button>}
    <button className="ap-secondary" disabled={busy} onClick={()=>setReload(value=>value+1)}>Reload records</button></div></header>
    {canReview && <nav className="ap-review-tabs" aria-label={title + ' views'}>
      <button data-tour-tab="All" type="button" disabled={busy} aria-pressed={!reviewing} onClick={() => setPendingOnly(false)}>All {title.toLowerCase()}</button>
      <button data-tour-tab="Pending decisions" type="button" disabled={busy} aria-pressed={reviewing} onClick={() => {
        setQuery(''); setStatus(''); setPendingOnly(true);
      }}>Pending decisions<PendingTabCount count={queue.total} description="" /></button>
    </nav>}
    {reviewing && reviewKey && !current && <p role="status" className="of-notice">Loading pending decisions…</p>}
    {reviewing && (current?.error || (pending && data.rows.reduce((sum, row) => sum + decisionCount(pending.get(String(row.id))), 0) !== queue.total)) &&
      <p role="alert" className="of-notice">Some pending decisions could not be matched. Reload records to try again.</p>}
    {notice && <p ref={noticeRef} tabIndex={-1} role="status" className="of-notice">{notice}</p>}
    {federationQueue ? <>
      {!reviewKey && <p role="status" className="of-notice">No decisions are waiting for review.</p>}
      {rows.map(row => <section className="ap-section of-federation-queue" key={row.id} aria-label={row.name}>
        <header className="ap-section-heading">
          <h2>{row.name}</h2>
          <button className="ap-secondary" type="button" disabled={busy} onClick={() => setSelected(row)}>View profile</button>
        </header>
        <EntityDecisionPanel {...{kind,client,session,scopeId}} entity={row} queued={pending.get(String(row.id))}
          onOpenReview={() => setHeldQueue(queue)} onCloseReview={refresh => {
            setHeldQueue(null);
            if (refresh) {
              setRequestRevision(value => value + 1);
              onReviewed?.();
            }
          }}
          profileBusy={busy} onBusyChange={setBusy} onSaved={decisionSaved} />
      </section>)}
    </> : !data && !error ? <RecordLoading label={`Loading ${title.toLowerCase()}…`} />
      : error ? <p role="alert" className="of-notice">{error}</p> : <>
      <div className="ap-filter-bar">
        <label className="of-search">Search {title.toLowerCase()}
          <input type="search" value={query} disabled={busy} onChange={e=>setQuery(e.target.value)} placeholder="Name or contact email…"/>
        </label>
        <label>Status<SearchableDropdown value={status} disabled={busy} onChange={e=>setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {[...new Set(data.rows.map(row=>row.status).filter(Boolean))].sort().map(value=><option key={value}>{value}</option>)}
        </SearchableDropdown></label>
      </div>
      <section className="ap-section of-table">
        <RecordTable sort={table}>{table.order(rows).map(row => <tr key={row.id}>
            <td><div className="of-name">
              {row.logo_url && <img src={safeMedia(row.logo_url)} referrerPolicy="no-referrer" width="44" height="44" alt="" loading="lazy"/>}
              <span><strong>{row.name}</strong><small>{row.short_name || row.slug || 'No short name recorded'}</small></span>
            </div></td>
            <td className="of-contact">{row.contact_email || 'No contact email'}<small>{row.contact_phone}</small></td>
            <td><ProfileStatus value={row.status} fallback="Not recorded" /></td>
            <td><button className="ap-secondary" disabled={busy} onClick={() => setSelected(row)}>View profile
              <PendingTabCount count={decisionCount(pending?.get(String(row.id)))} />
            </button></td>
          </tr>)}</RecordTable>
        {!rows.length && (!reviewing || !reviewKey || pending?.size > 0) && <p className="of-notice">
          {reviewing && !reviewKey ? 'No decisions are waiting for review.' : 'No records match these filters.'}
        </p>}
      </section>
      <p className="of-result-count">{rows.length} of {data.rows.length} {data.rows.length === 1 ? 'record' : 'records'}</p>
    </>}

    {selected&&<ProfileDialog key={selected.id} {...{kind,client,session,scopeId}} row={selected}
      canReviewHostAgreement={eventId => canRespondToSapaHostAgreement(permissions, selected.id, eventId)}
      canManageLinks={platformOrganisations} canManageFederationLinks={platformFederations} canManageFederationMembers={platformFederations||data.federationOwnerIds.includes(selected.id)} canSearchDirectory={platformFederations} onRecordAction={platformOrganisations&&canManageRecords ? mode=>openRecordAction(mode,selected) : undefined} onOpenPayouts={onOpenPayouts} onOpenHost={canOpenHost(selected) ? openHost : undefined} readOnly={!data.superAdmin&&(!data.editableIds.includes(String(selected.id))||selected.status!=='approved')} onBusyChange={setBusy} onClose={({refresh})=>{setSelected(null);if(refresh)setReload(value=>value+1);}} onSaved={saved=>{setData(current=>({...current,rows:current.rows.map(row=>row.id===saved.id?saved:row)}));setNotice('Profile saved.');}} onDecisionSaved={decisionSaved}/>}
    {platformFederations&&newFederation&&<ProfileDialog key={`new-federation:${newFederation.id}`} {...{kind,client,session,scopeId}} row={newFederation} creating
      onBusyChange={setBusy} onClose={({refresh})=>{
        setNewFederation(null);
        if(refresh&&!data.rows.some(row=>row.id===newFederation.id))setReload(value=>value+1);
        else requestAnimationFrame(()=>federationCreateTrigger.current?.focus());
      }} onSaved={saved=>{
        setData(current=>({...current,rows:[...current.rows,saved].sort((a,b)=>a.name.localeCompare(b.name))}));
        setStatus('');setQuery('');setNotice('Federation created.');
      }} onOpenCreated={saved=>{setNewFederation(null);setSelected(saved);}}/>}
    {recordDialog&&<OrganisationRecordDialog key={recordDialog.mode+':'+(recordDialog.organisation?.id||'new')} client={client} session={session}
      scopeId={scopeId} {...recordDialog} onBusyChange={setBusy}
      onClose={({refresh})=>{setRecordDialog(null);if(refresh)setReload(value=>value+1);}}
      onSaved={result=>{if(result.action==='delete')setData(current=>({...current,rows:current.rows.filter(row=>row.id!==result.id)}));}}/>}
    {platformOrganisations&&activityOpen&&<Suspense fallback={<RecordLoading label="Opening organisation activity…"/>}>
      <OrganisationActivityLog client={client} session={session} scopeId={scopeId} onClose={()=>setActivityOpen(false)}/>
    </Suspense>}
  </div>;
}

function OrganisationRejectionFeedback({ client, userId, scopeId, organisationId }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    loadOrganisationRejectionFeedback(client, organisationId, { userId, scopeId, signal: controller.signal })
      .then(feedback => { if (!controller.signal.aborted) setResult({ feedback }); })
      .catch(error => { if (!controller.signal.aborted) setResult({ error: error.message }); });
    return () => controller.abort();
  }, [client, userId, scopeId, organisationId]);

  if (result?.error) return <p role="alert">{result.error}</p>;
  if (!result?.feedback) return null;
  return <section className="of-notice"><h3>Application rejection feedback</h3>
    <p className="of-rejection-feedback">{result.feedback}</p></section>;
}

const federationSections = [
  ['Identity', ['name', 'short_name', 'slug', 'about']],
  ['Contact and website', ['contact_email', 'contact_phone', 'whatsapp_number', 'website_url']],
  ['Branding and images', ['brand_color', 'logo_url', 'cover_image_url']],
  ['RankedIn references', ['rankedin_events_org_id', 'rankedin_rankings_org_id']],
];

function FederationFields({draft,change,firstField,files,onFile,onValidation}) {
  return <div className="of-federation-editor">
    {federationSections.map(([title, fields], index) => <details key={title} className="of-edit-section" open={index === 0 || undefined}>
      <summary>{title}</summary>
      <div className="of-fields">{fields.map(key => <div key={key} className={key === 'about' ? 'of-wide-field' : undefined}><label>{labels[key]}
        {key === 'about' ? <textarea name={key} rows={4} value={draft[key] || ''} onChange={event => change(key, event.target.value)} />
          : <input name={key} required={key === 'name' || key === 'slug'} ref={key === 'name' ? firstField : undefined}
              type={key.includes('email') ? 'email' : key.endsWith('_url') ? 'url' : key.endsWith('_phone') || key === 'whatsapp_number' ? 'tel' : 'text'}
              value={draft[key] || ''} onChange={event => {
                if (files[key]) onFile(key,null);
                change(key,event.target.value);
              }} />}
        {['logo_url', 'cover_image_url'].includes(key) && safeMedia(draft[key]) && <img src={safeMedia(draft[key])} referrerPolicy="no-referrer"
          width="160" height="90" alt={`${labels[key]} preview`} />}
      </label>{['logo_url','cover_image_url'].includes(key)&&<ProfileImageUpload field={key} file={files[key]}
        label={key === 'logo_url' ? 'Upload federation logo' : 'Upload federation cover'} {...{onFile,onValidation}} />}</div>)}</div>
    </details>)}
    <FederationProfileFields draft={draft} onChange={change} />
  </div>;
}

function ProfileDialog({kind,client,session,scopeId,row,creating=false,readOnly,onOpenCreated,onOpenPayouts,onOpenHost,onRecordAction,canManageLinks,canManageFederationLinks,canManageFederationMembers,canSearchDirectory,canReviewHostAgreement,onClose,onSaved,onBusyChange,onDecisionSaved}){
  const [related,setRelated]=useState(null),[relatedError,setRelatedError]=useState('');
  const [linkedRecordsOpened, setLinkedRecordsOpened] = useState(false);
  const [linkedRevision, setLinkedRevision] = useState(0);
  const [relationshipRevision, setRelationshipRevision] = useState(0);
  const [federationMembersOpen,setFederationMembersOpen]=useState(false);
  const memberTrigger=useRef(null);
  useEffect(() => {
    if (creating) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      setRelatedError('Linked records timed out. Close and reopen to retry.');
    }, 30000);
    loadEntityRelated(client, kind, row, { userId: session?.user?.id, scopeId, signal: controller.signal },
      { includeOrganisations: !canManageFederationLinks })
      .then(value => { if (!controller.signal.aborted) setRelated(value); })
      .catch(error => { if (!controller.signal.aborted) setRelatedError(error.message); })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [canManageFederationLinks, client, creating, kind, row, session?.user?.id, scopeId, linkedRevision]);
  const [draft,setDraft]=useState({...row}),[files,setFiles]=useState({}),[review,setReview]=useState(false),[validation,setValidation]=useState('');
  const [editing, setEditing] = useState(creating);
  const {bindDialog,busy,error,result,close,run}=useEventOperation({client,event:{id:row.id},session,scopeId,onClose,onSaved,onBusyChange});
  const slugManuallyEdited=useRef(false), reviewTitle=useRef(null), firstField=useRef(null), editTitle=useRef(null), editTrigger=useRef(null), profileBody=useRef(null);
  const overview = !creating && (!editing || Boolean(result));
  useEffect(()=>{
    if (profileBody.current) profileBody.current.scrollTop = 0;
    if (!editing || result) return;
    if (review) reviewTitle.current?.focus();
    else if (creating) firstField.current?.focus();
    else editTitle.current?.focus();
  },[creating,editing,review,result]);
  const change=(key,value)=>{
    if(creating&&key==='slug')slugManuallyEdited.current=true;
    const slug=creating&&key==='name'&&!slugManuallyEdited.current?federationSlug(value):null;
    setDraft(current=>({...current,[key]:value,...(slug!==null&&{slug})}));setValidation('');
  };
  const onFile=(key,file)=>{
    setFiles(current=>Object.fromEntries([...Object.entries(current).filter(([field])=>field!==key),...(file ? [[key,file]] : [])]));
    setValidation('');
  };
  const submit=e=>{
    e.preventDefault();
    if(!editing||readOnly||decisionBusy||decisionDone)return;
    try{
      const patch=entityPatch(kind,creating?{}:row,draft);
      if(Object.keys(files).some(key=>sponsorFileIndex(key)!=null&&!String(draft.sponsors?.[sponsorFileIndex(key)]?.name||'').trim())){
        setValidation('Name each sponsor with a staged logo.');
        return;
      }
      if(!Object.keys(patch).length&&!Object.keys(files).length){setValidation('No changes to save.');return;}
      if(!review){setReview(true);return;}
      const context={userId:session?.user?.id,scopeId,files};
      run(checks=>creating?createFederation(client,row.id,draft,{...context,...checks})
        :saveEntityProfile(client,kind,row,draft,{...context,...checks}));
    }catch(err){setValidation(err.message);}
  };
  const dirty=Object.keys(files).length>0||ENTITY_FIELDS[kind].some(key=>!entityEqual(draft[key]??'',row[key]??''));
  useEffect(()=>{if(!dirty)return;const handler=e=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',handler);return()=>window.removeEventListener('beforeunload',handler);},[dirty]);
  const [discard,setDiscard]=useState(null),[decisionBusy,setDecisionBusy]=useState(false),[decisionDone,setDecisionDone]=useState(false);
  const changeDecisionBusy=value=>{setDecisionBusy(value);onBusyChange?.(value);};
  const returnToOverview = () => {
    setDraft({...row}); setFiles({}); setReview(false); setEditing(false); setDiscard(null); setValidation('');
    requestAnimationFrame(() => editTrigger.current?.focus());
  };
  const requestLeave = target => {
    if (busy || decisionBusy) return;
    if (dirty && !result) setDiscard(target);
    else if (target === 'overview') returnToOverview();
    else close();
  };
  const displayed = result || row;
  const organisation = kind === 'organisations';
  const publicProfile = displayed.slug && displayed.status === (organisation ? 'approved' : 'published');
  const decisions = !result && !decisionDone && <EntityDecisionPanel key={relationshipRevision}
    {...{kind,client,session,scopeId}} entity={row} profileBusy={busy} onBusyChange={changeDecisionBusy}
    onSaved={outcome => {
      onDecisionSaved?.(outcome);
      if (!organisation) {
        setRelated(null);
        setRelatedError('');
        setLinkedRevision(value => value + 1);
      }
      if (organisation && outcome.action === 'application') setDecisionDone(true);
    }} />;
  const actions = <div className="of-profile-shortcuts">
    {onOpenHost && <button type="button" disabled={decisionBusy} onClick={onOpenHost}>
      <CalendarDays size={18} aria-hidden="true" />Open host events</button>}
    {organisation && displayed.status === 'approved' && onOpenPayouts && <button type="button" disabled={decisionBusy}
      onClick={() => onOpenPayouts(displayed)}><Landmark size={18} aria-hidden="true" />Banking and payouts</button>}
    {organisation && onRecordAction && !decisionDone && <button type="button" disabled={decisionBusy}
      onClick={() => onRecordAction('team')}><Users size={18} aria-hidden="true" />Manage members</button>}
    {canManageFederationMembers && <button ref={memberTrigger} type="button" disabled={decisionBusy}
      onClick={() => setFederationMembersOpen(true)}><Users size={18} aria-hidden="true" />Manage members</button>}
  </div>;
  return <><dialog ref={bindDialog} className="ap-payment-dialog of-dialog of-profile-dialog" aria-labelledby="of-profile-title"
    onCancel={event => { event.preventDefault(); requestLeave('close'); }}>
    <EntityProfileHeader {...{kind, creating}} row={displayed} media={safeMedia} busy={busy || decisionBusy} onClose={() => requestLeave('close')} />
    <form onSubmit={submit}>
      <div className="of-profile-body" ref={profileBody}>
        {result && <p className="of-profile-notice" role="status">{creating ? 'Federation created.' : 'Profile changes saved.'}</p>}
        {overview && <>
          {!organisation && decisions}
          <EntityProfileOverview kind={kind} row={displayed} media={safeMedia} actions={actions} readOnly={readOnly} />
          {organisation && canManageLinks && row.status === 'rejected' && <OrganisationRejectionFeedback
            client={client} userId={session?.user?.id} scopeId={scopeId} organisationId={row.id} />}
          <details className="of-related of-linked-records" open={organisation || undefined}
            onToggle={event => { if (event.currentTarget.open) setLinkedRecordsOpened(true); }}>
            <ProfileSummary icon={CalendarDays} count={related && `${related.events.length} ${related.events.length === 1 ? 'event' : 'events'}`}>
              Linked records
            </ProfileSummary>
            {canManageFederationLinks && linkedRecordsOpened && <FederationOrganisationLinks {...{ client, session, scopeId }}
              federation={displayed} onBusyChange={changeDecisionBusy} onChanged={() => setRelationshipRevision(value => value + 1)} />}
            {relatedError ? <p role="alert">{relatedError}</p> : !related ? <p role="status">Loading linked records…</p> :
              <LinkedRecords events={related.events} organisations={!organisation && !canManageFederationLinks ? related.organisations : null}
                hostOrganisationId={organisation ? row.id : undefined} canReviewHostAgreement={canReviewHostAgreement} />}
          </details>
          {organisation && decisions}
          {organisation && canManageLinks && !result && !decisionDone && <OrganisationRelationships client={client} organisation={row} session={session}
            scopeId={scopeId} onBusyChange={changeDecisionBusy} />}
          {organisation && onRecordAction && !decisionDone && <details className="of-related">
            <ProfileSummary icon={Settings2}>Administrative actions</ProfileSummary>
            <button className="ap-danger" type="button" disabled={decisionBusy}
              onClick={() => onRecordAction('delete')}>Delete organisation</button>
          </details>}
          {decisionDone && <p role="status" className="of-profile-notice">Application decision saved. Close to return to the updated register.</p>}
        </>}
        {!overview && !result && (review ? <section className="of-profile-review">
          <h3 ref={reviewTitle} tabIndex={-1}>{creating ? 'Review new federation' : 'Review profile changes'}</h3>
          {creating && draft.status === 'published' && <p>This federation will appear on the public website after creation.</p>}
          <dl>{Object.entries({...entityPatch(kind, creating ? {} : row, draft), ...files}).map(([key,value]) => {
            const sponsorIndex = sponsorFileIndex(key);
            return <div key={key}><dt>{labels[key] || (sponsorIndex != null ? `${draft.sponsors?.[sponsorIndex]?.name || 'Sponsor'} logo` : key)}</dt>
              {creating ? <dd>{files[key] ? <span>Upload {value.name}</span> : <EntityProfileReviewValue field={key} value={value} />}</dd> : <dd className="of-review-pair">
                <div><small>Current</small><EntityProfileReviewValue field={sponsorIndex != null ? 'logo_url' : key}
                  value={sponsorIndex != null ? previousSponsorLogo(row.sponsors, draft.sponsors?.[sponsorIndex]?.name) : row[key]} /></div>
                <div><small>After saving</small>{files[key] ? <span>Upload {value.name}</span> : <EntityProfileReviewValue field={key} value={value} />}</div>
              </dd>}</div>;
          })}</dl>
        </section> : <section className="of-profile-edit">
          {!creating && <h3 ref={editTitle} tabIndex={-1}>Edit profile</h3>}
          <fieldset className="of-profile-fieldset" disabled={readOnly || busy || decisionBusy || decisionDone || Boolean(error)}
            onInvalidCapture={event => {
              const section = event.target.closest('details:not([open])');
              if (section) { section.open = true; requestAnimationFrame(() => event.target.focus()); }
            }}>
            {organisation ? <OrganisationProfileFields draft={draft} onChange={change} files={files} onFile={onFile}
              onRemoveSponsor={index => setFiles(previous => removeSponsorMedia(previous,index))} onValidation={setValidation} />
              : <FederationFields {...{draft,change,firstField,files,onFile}} onValidation={setValidation} />}
          </fieldset>
        </section>)}
        {(validation || error) && <p role="alert" className="of-profile-error">{validation || error}</p>}
        {discard && <div className="of-profile-discard" role="group" aria-label="Unsaved profile changes"><p>Discard these unsaved profile changes?</p>
          <div className="of-profile-actions"><button className="ap-secondary" type="button" onClick={() => setDiscard(null)}>Keep editing</button>
            <button className="ap-danger" type="button" onClick={discard === 'overview' ? returnToOverview : close}>Discard changes</button></div>
        </div>}
      </div>
      <footer className="of-profile-footer">
        {!result && <RecordTour name="Organisation or federation" />}
        {overview && publicProfile && <a className="of-profile-public" target="_blank" rel="noopener noreferrer"
          href={`https://4mpadel.co.za/${kind}/${encodeURIComponent(displayed.slug)}`}>View public page <ExternalLink size={15} aria-hidden="true" /></a>}
        <button className="ap-secondary" type="button" disabled={busy || decisionBusy} onClick={() => requestLeave('close')}>{result ? 'Done' : 'Close'}</button>
        {overview && !readOnly && !result && !decisionDone && <button type="button" ref={editTrigger} className="ap-primary" disabled={decisionBusy}
          onClick={() => setEditing(true)}><SquarePen size={16} aria-hidden="true" />Edit profile</button>}
        {!creating && !overview && <button type="button" className="ap-secondary" disabled={busy || decisionBusy}
          onClick={() => requestLeave('overview')}>Back to overview</button>}
        {creating && result && <button className="ap-primary" type="button" onClick={() => onOpenCreated(result)}>Open federation profile</button>}
        {review && !result && <button type="button" className="ap-secondary" disabled={busy || Boolean(error)} onClick={() => setReview(false)}>Back to editing</button>}
        {editing && !result && !readOnly && !decisionDone && <button className="ap-primary" disabled={busy || decisionBusy || Boolean(error)}>
          {busy ? 'Saving…' : creating ? (review ? 'Confirm create federation' : 'Review federation') : (review ? 'Confirm profile changes' : 'Review changes')}
        </button>}
      </footer>
    </form>
  </dialog>
    {federationMembersOpen&&canManageFederationMembers&&<FederationMembersDialog federation={row} {...{client,session,scopeId,canSearchDirectory}}
      onBusyChange={onBusyChange} onClose={()=>{setFederationMembersOpen(false);requestAnimationFrame(()=>memberTrigger.current?.focus());}}/>}
  </>;
}
