/* eslint-disable react-hooks/set-state-in-effect -- reset asynchronous authorised query state on identity change */
import React, { useEffect, useState } from 'react';
import { ChevronDown, MapPin, Plus, RefreshCw, Search } from 'lucide-react';
import RecordLoading from './RecordLoading';
import { loadClubGroupDirectory, safeClubRelationshipImage } from './clubRelationships.js';
import { clubStatusLabel, clubStatusTone } from './clubsData.js';
import { safeClubWebsite } from './clubDetailsData.js';
import ClubGroupMembership from './ClubGroupMembership.jsx';
import ClubGroupTeamDialog from './ClubGroupTeamDialog.jsx';
import { clubGroupTeamAvailable } from './clubGroupTeam.js';
import ClubGroupProfileDialog from './ClubGroupProfileDialog.jsx';
import { reviewClubGroupBranding } from './clubGroupProfile.js';

function GroupLogo({ group }) {
  const logo = safeClubRelationshipImage(group.logo_url);
  const [failed, setFailed] = useState(null);
  return <span className="clubs-group-logo" aria-hidden="true">
    {logo && failed !== logo ? <img src={logo} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(logo)}/>
      : (group.name || 'C').slice(0, 1).toUpperCase()}
  </span>;
}

export default function ClubGroupsView({ client, session, scopeId, onOpenClub }) {
  const [state, setState] = useState(null), [query, setQuery] = useState(''), [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState(null);
  const [membership, setMembership] = useState(null), [notice, setNotice] = useState(''), [saving, setSaving] = useState(false);
  const context = `${session?.user?.id}:${scopeId}`;
  useEffect(() => {
    const controller = new AbortController(); setMembership(null); setEditor(null); setState({ context, client, loading: true });
    const timer = setTimeout(() => { controller.abort(); setState({ context, client, error: 'Loading timed out. Refresh groups to try again.' }); }, 20000);
    const options={client,userId:session?.user?.id,scopeId,signal:controller.signal};
    Promise.all([loadClubGroupDirectory({...options,includeCandidates:true}),clubGroupTeamAvailable(options).catch(()=>false)])
      .then(([directory,canAssignTeam])=>{if(!controller.signal.aborted)setState({context,client,...directory,canAssignTeam});})
      .catch(error => { if (!controller.signal.aborted) setState({ context, client, error: error.message }); }).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, context, session?.user?.id, scopeId, revision]);
  const current = state?.context === context && state.client === client ? state : null;
  const rows = (current?.rows || []).filter(group => [group.name, group.short_name, group.city, ...group.venues.map(club => club.name)].some(text => String(text || '').toLowerCase().includes(query.trim().toLowerCase())));
  const ready = current && !current.loading && !current.error;
  return <section className="clubs-groups ap-section">
    <header className="clubs-groups-heading">
      <div>
        <h2>Club groups</h2>
        <p>Manage shared branding and linked venues.</p>
      </div>
      <div className="fo-report-actions">
        <button type="button" className="ap-secondary" disabled={current?.loading || saving}
          onClick={() => { setNotice(''); setRevision(value => value + 1); }}>
          <RefreshCw size={15} aria-hidden="true"/>Refresh groups
        </button>
        {ready && <button className="ap-primary" type="button" disabled={saving} onClick={() => setEditor({ group:null })}>
          <Plus size={17} aria-hidden="true"/>Create club group
        </button>}
      </div>
    </header>
    <div className="clubs-group-filters">
      <label className="fo-search">
        <Search size={17} aria-hidden="true"/>
        <input type="search" aria-label="Search club groups" placeholder="Search group or venue…" value={query} onChange={event => setQuery(event.target.value)}/>
      </label>
      {ready && <span role="status">{query.trim() ? rows.length + ' of ' : ''}{current.rows.length} {current.rows.length === 1 ? 'group' : 'groups'}</span>}
    </div>
    {notice && <p className="clubs-group-message" role="status">{notice}</p>}
    {!current || current.loading ? <RecordLoading label="Loading club groups…"/> : current.error ?
      <p className="clubs-group-message" role="alert">{current.error}</p> :
      <>
        {!rows.length && <p className="clubs-group-message">{query.trim() ? 'No matching groups or venues.' : 'No club groups yet.'}
          {query.trim() && <button type="button" className="ap-text-button" onClick={() => setQuery('')}>Clear search</button>}
        </p>}
        {rows.map(group => <details key={group.id} className="clubs-group">
          <summary>
            <GroupLogo group={group}/>
            <span className="clubs-group-name"><strong>{group.name}</strong>
              <span>{[group.city, group.province].filter(Boolean).join(', ')}</span>
            </span>
            <span className="clubs-group-total"><MapPin size={15} aria-hidden="true"/>{group.venues.length} {group.venues.length === 1 ? 'venue' : 'venues'}</span>
            <span className={'ap-status ap-status--' + clubStatusTone(group.status)}>{clubStatusLabel(group.status)}</span>
            <ChevronDown className="clubs-group-chevron" aria-hidden="true" size={18}/>
          </summary>
          <div className="clubs-group-body">
            <p>{group.about || 'No group description recorded.'}</p>
            <dl className="clubs-fields">
              <dt>Shared logo</dt><dd>{group.share_logo ? 'Inherited by linked venues' : 'Venue-specific'}</dd>
              <dt>Shared website</dt><dd>{group.share_website ? 'Inherited by linked venues' : 'Venue-specific'}</dd>
            </dl>
            {safeClubWebsite(group.website_url) && <a href={safeClubWebsite(group.website_url)} target="_blank" rel="noopener noreferrer">Visit group website ↗</a>}
            <ul className="clubs-management-list">
              {group.venues.map(club => <li key={club.id}>
                <div><strong>{club.name}</strong><p>{club.city || 'City not recorded'}</p></div>
                <div className="fo-report-actions">
                  <button className="ap-secondary" disabled={saving} onClick={() => onOpenClub(club)}>View club</button>
                  <button className="ap-secondary" disabled={saving} onClick={() => setMembership({ groupId: group.id, venue: club })}>Unlink venue</button>
                </div>
              </li>)}
            </ul>
            {!group.venues.length && <p>No venues linked.</p>}
            <div className="fo-report-actions">
              <button className="ap-secondary" disabled={saving} onClick={() => setMembership({ groupId: group.id, venue: null })}>Link venue</button>
              <button type="button" className="ap-secondary" disabled={saving} onClick={()=>setEditor({group})}>Edit club group</button>
              {current.canAssignTeam&&group.venues.length>0&&<button type="button" className="ap-secondary" disabled={saving}
                onClick={()=>setEditor({group,team:true})}>Assign team access</button>}
              {reviewClubGroupBranding(group).venues.length>0&&<button type="button" className="ap-secondary" disabled={saving} onClick={()=>setEditor({group,branding:reviewClubGroupBranding(group)})}>Review shared branding</button>}</div>
              {membership?.groupId === group.id && <ClubGroupMembership key={membership.venue?.id || 'link'} client={client} session={session} scopeId={scopeId} group={group} groups={current.rows}
                clubs={current.clubs} selectedVenue={membership.venue} onBusyChange={setSaving} onCancel={refresh => { setMembership(null); if (refresh) setRevision(value => value + 1); }}
                onSaved={(venue, action) => { setNotice(`${venue.name} ${action === 'link' ? 'linked to' : 'unlinked from'} ${group.name}.`); setRevision(value => value + 1); }}/>}
          </div>
        </details>)}
      </>}
    {editor&&(editor.team?<ClubGroupTeamDialog key={editor.group.id} client={client} session={session} scopeId={scopeId} group={editor.group} onBusyChange={setSaving}
      onSaved={saved=>setNotice(`Group access updated for ${saved.changed.length} venues.`)}
      onClose={({refresh})=>{setEditor(null);if(refresh)setRevision(value=>value+1);}}/>
      : <ClubGroupProfileDialog key={editor.group?.id||'create'} client={client} session={session} scopeId={scopeId} {...editor} onBusyChange={setSaving}
        onSaved={setNotice} onClose={({refresh})=>{setEditor(null);if(refresh)setRevision(value=>value+1);}}/>)}
  </section>;
}
