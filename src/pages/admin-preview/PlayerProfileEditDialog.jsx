import { birthDateFromSouthAfricanId } from '../../../mobile/src/lib/south-african-id.ts';
import { PLAYING_LEVELS } from '../../utils/playingLevel.js';
import { ageFromBirthDate, profileToday } from '../../utils/profileDetails.js';
import SearchableDropdown from "../../components/SearchableDropdown";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ADMIN_PLAYER_TEAMS } from '../../utils/adminPlayerProfile.admin.js';
import { MAX_PLAYER_GALLERY_PHOTOS } from '../../utils/playerGallery.js';
import { Dialog } from './PlayersWorkspace';
import { galleryImageUrl } from './galleryData.js';
import RecordLoading from './RecordLoading';
import { readAll } from './playersData';
import { createPlayerProfileDraft, loadEditablePlayer, planPlayerGallery, playerGalleryAccept, profilePatch, readPlayerGallery, savePlayerProfile } from './playerProfileEdit';
import { verifyPlayerEditAccess } from './playerProfileAccess.js';
import { uploadPlayerProfilePhoto } from './playerProfilePhoto';
import PrivatePlayerProfileEditor from './PrivatePlayerProfileEditor';
import PrivatePlayerIdentityEditor from './PrivatePlayerIdentityEditor';
import './PlayerProfileEditDialog.css';
import { createPlayerAccountProfile, validateNewPlayerIdentity, playerCreationPayload, verifyPlayerAccountAccess } from './playerAccountActions';

// Exact control values from the existing PlayerManager editor.
const BRANDS = ['Adidas', 'Babolat', 'Bull Padel', 'Nox', 'Varlion', 'Oxdog', 'Wilson', 'Head', 'Siux'];
const REGIONS = ['Eastern Cape', 'Free State', 'Gauteng', 'KwaZulu-Natal', 'Limpopo', 'Mpumalanga', 'Northern Cape', 'North West', 'Western Cape'];
const labels = { player_team: 'Player team', playing_hand: 'Playing hand', court_side: 'Court side', name: 'Full name', email: 'Email', contact_number: 'Contact number', instagram_link: 'Instagram', nationality: 'Nationality', racket_brand: 'Racket brand', bio: 'Biography', rank_label: 'Rank label', points: 'Points', win_rate: 'Win rate', age_group: 'Age group', category: 'Playing level', region: 'Region', level: 'Level', home_club: 'Home club', club_id: 'Club link', gender: 'Gender', sponsors: 'Sponsors', image_url: 'Player photo', approved: 'Approved', license_type: 'Licence status', paid_registration: 'Paid registration' };
const display = (value, key) => key === 'player_team' ? (ADMIN_PLAYER_TEAMS[value] || 'No team') : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value ?? '') || 'Not set';

function GalleryPreview({ url, position }) {
  const safeUrl = galleryImageUrl(url);
  const [failed, setFailed] = useState(false);
  return safeUrl && !failed
    ? <img src={safeUrl} alt={`Gallery photo ${position}`} width="128" height="96" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    : <span className="pp-gallery-placeholder">Preview unavailable</span>;
}

function PlayerGalleryReview({ photos, removed, files }) {
  return <section className="pp-gallery" aria-label="Gallery changes">
    <h3>Gallery changes</h3>
    {removed.length > 0 && <><p>Remove from this profile</p><ul className="pp-gallery-items">
      {removed.map(index => <li key={index}><GalleryPreview url={photos[index]} position={index + 1} /><span>Gallery photo {index + 1}</span></li>)}
    </ul></>}
    {files.length > 0 && <><p>Upload to this profile</p><ul className="pp-gallery-files">
      {files.map((file, index) => <li key={index}>{file.name}</li>)}
    </ul></>}
  </section>;
}

export default function PlayerProfileEditDialog({ player, client, onClose, onSaved, creating = false, userId, scopeId, actingForPlayer = false, canManageLicences, canManageIdentity = false, canAssignPlayerTeams = false, playerTeamsAvailable = false }) {
  const [original, setOriginal] = useState(null), [inputDraft, setDraft] = useState(null), [error, setError] = useState(''), [review, setReview] = useState(false), [busy, setBusy] = useState(false), [blocked, setBlocked] = useState(false);
  const [clubs, setClubs] = useState([]), [clubError, setClubError] = useState(''), [uploading, setUploading] = useState(false), [photoNotice, setPhotoNotice] = useState('');
  const draft = creating && inputDraft && inputDraft.birth == null
    ? { ...inputDraft, birth: birthDateFromSouthAfricanId(inputDraft.identity || '') || '' }
    : inputDraft;
  const [removedGallery, setRemovedGallery] = useState([]);
  const [galleryFiles, setGalleryFiles] = useState([]);
  const [privateView, setPrivateView] = useState('');
  const [privateBusy, setPrivateBusy] = useState(false);
  const [privateNotice, setPrivateNotice] = useState('');
  const lock = useRef(false), mounted = useRef(false);
  const privateLock = useRef(false), privateAction = useRef(null), identityAction = useRef(null), restorePrivateAction = useRef('');
  const operationContext = useMemo(() => ({
    active: true, client, playerId: player?.id, userId, scopeId,
    actingFor: actingForPlayer ? { name: player.name, email: player.email } : null,
    isCurrent() { return this.active; },
  }), [client, userId, scopeId, player?.id, actingForPlayer, player?.name, player?.email]);
  useLayoutEffect(() => { operationContext.active = true; return () => { operationContext.active = false; }; }, [operationContext]);
  useLayoutEffect(() => {
    if (!privateView && restorePrivateAction.current) {
      const trigger = restorePrivateAction.current === 'identity' ? identityAction : privateAction;
      restorePrivateAction.current = '';
      trigger.current?.focus();
    }
  }, [privateView]);
  useEffect(() => {
    let active = true; mounted.current = true;
    const { client, playerId, userId, scopeId } = operationContext;
    const context = { userId, scopeId, isCurrent: () => active };
    (creating ? verifyPlayerAccountAccess(client, context).then(() => ({})) : (async () => {
      if (!operationContext.userId) {
        const actor = await verifyPlayerEditAccess(client);
        if (!active || !operationContext.active) throw new Error('The editing context changed.');
        operationContext.userId = actor.id;
        operationContext.userEmail = actor.email;
      }
      return loadEditablePlayer(client, playerId, operationContext);
    })()).then(async row => {
      if (!active) return;
      setOriginal(row); setDraft(createPlayerProfileDraft(row));
      try {
        const rows = await readAll(() => client.from('clubs').select('id,name').not('status', 'in', '(pending,rejected,in_review)').order('name'));
        if (active) setClubs(rows);
      } catch { if (active) setClubError('Club directory could not be loaded. Existing club is preserved; reopen to retry.'); }
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; mounted.current = false; };
  }, [creating, operationContext]);
  const close = () => { if (!lock.current && !privateLock.current) onClose(); };
  const trackPrivateBusy = useCallback(pending => {
    privateLock.current = pending;
    setPrivateBusy(pending);
  }, []);
  const returnFromPrivate = outcome => {
    if (outcome?.saved) setPrivateNotice(outcome.proofCleanupFailed
      ? 'Private details saved. The previous screenshot still needs to be removed.' : 'Private details saved.');
    if (outcome?.identitySaved) setPrivateNotice('ID or passport change saved.');
    restorePrivateAction.current = privateView;
    setPrivateView('');
  };
  const openPrivate = view => {
    if (!lock.current && operationContext.active) { setPrivateNotice(''); setPrivateView(view); }
  };
  const change = (key, value) => setDraft(current => ({ ...current, [key]: value }));
  const canEditTeam = canAssignPlayerTeams && scopeId === 'all';
  const gallery = readPlayerGallery(original?.additional_images);
  const galleryCount = gallery.length - removedGallery.length + galleryFiles.length;
  const galleryChanges = { removed: removedGallery, files: galleryFiles };
  const stageGallery = event => {
    const files = [...event.target.files];
    event.target.value = '';
    if (!files.length || lock.current) return;
    try {
      const next = [...galleryFiles, ...files];
      planPlayerGallery(original.additional_images, { ...galleryChanges, files: next });
      setGalleryFiles(next);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  };
  const upload = async event => {
    const file = event.target.files?.[0]; event.target.value = '';
    if (!file || lock.current) return;
    lock.current = true; setUploading(true); setError('');
    try { const url = await uploadPlayerProfilePhoto(client, player.id, file, operationContext); if (mounted.current && operationContext.active) { change('image_url', url); setPhotoNotice('Photo uploaded. Save the profile to apply it. Closing without saving leaves the uploaded file unused.'); } }
    catch (err) { if (mounted.current) setError(err.message); }
    finally { lock.current = false; if (mounted.current) setUploading(false); }
  };
  const submit = async event => {
    event.preventDefault(); if (lock.current || blocked) return;
    try {
      if (creating) validateNewPlayerIdentity(draft);
      const patch = creating ? playerCreationPayload(draft, clubs) : profilePatch(original, draft, clubs);
      const hasGalleryChanges = !creating && planPlayerGallery(original.additional_images, galleryChanges).changed;
      if (Object.hasOwn(patch, 'player_team') && !canEditTeam) { setError('Only super admins can change the team.'); return; }
      if (!Object.keys(patch).length && !hasGalleryChanges) { setError('No profile changes to save.'); return; }
      if (!review) { setError(''); setReview(true); return; }
      lock.current = true; setBusy(true); setError('');
      const saved = creating ? await createPlayerAccountProfile(client, draft, clubs, { userId, scopeId, isCurrent: () => operationContext.active && mounted.current })
        : await savePlayerProfile(client, original, draft, clubs, operationContext, galleryChanges);
      if (mounted.current && operationContext.active) onSaved(saved);
    } catch (err) { if (mounted.current) { setError(err.message); if (lock.current) setBlocked(true); } }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  };
  const input = (key, type = 'text') => <label key={key}>{labels[key]}<input name={key} readOnly={actingForPlayer && key === 'email'} required={key === 'name'} type={type} value={draft[key] ?? ''} onChange={e => change(key, e.target.value)}/></label>;
  const select = (key, values, placeholder = 'Select') => <label>{labels[key]}<SearchableDropdown name={key} value={draft[key] || ''} onChange={e => change(key, e.target.value)}><option value="">{placeholder}</option>{draft[key] && !values.includes(draft[key]) && <option value={draft[key]}>{draft[key]}</option>}{values.map(value => <option key={value}>{value}</option>)}</SearchableDropdown></label>;
  const patch = review ? (creating ? playerCreationPayload(draft, clubs) : profilePatch(original, draft, clubs)) : {};
  if (privateView === 'details' || (privateView === 'identity' && canManageIdentity && scopeId === 'all')) {
    const identity = privateView === 'identity';
    return <Dialog title={`${identity ? 'ID or passport' : 'Private details'} for ${player.name || 'player'}`} onClose={close}
      className="pp-profile-editor" kicker="Player directory" busy={privateBusy}>
      {identity ? <PrivatePlayerIdentityEditor client={client} playerId={player.id} context={operationContext}
        onBack={returnFromPrivate} onBusyChange={trackPrivateBusy} />
        : <PrivatePlayerProfileEditor client={client} playerId={player.id} context={operationContext} fallbackAge={original?.age ?? player.age}
          onBack={returnFromPrivate} onBusyChange={trackPrivateBusy} />}
    </Dialog>;
  }
  return <Dialog title={creating ? 'Add player profile' : `Edit ${player.name || 'player'} profile`} onClose={close} className="pp-profile-editor" kicker="Player directory" busy={busy || uploading}><form className="pp-action-form pp-full-profile" onSubmit={submit}>
    {creating && <p className="pp-notice">Creates a player profile only. No sign-in account, invitation or licence is created. Upload photos after saving the profile.</p>}
    {error && <p className="pp-notice" role="alert">{error}</p>}
    {!draft && !error && <RecordLoading label="Loading editable profile…"/>}
    {draft && (review ? <><h3>Review changes</h3><dl className="pp-facts">{Object.entries(patch).filter(([key, value]) => !creating || ['points', 'approved'].includes(key) || (value !== '' && value != null && value !== '[]')).map(([key, value]) => <div key={key}><dt>{labels[key]}</dt><dd>{key === 'image_url' ? value ? <img src={value} width="96" height="96" alt="New player photo"/> : 'Remove player photo' : creating ? display(value, key) : <>{display(original[key], key)} → {display(value, key)}</>}</dd></div>)}</dl>
      {(removedGallery.length > 0 || galleryFiles.length > 0) && <PlayerGalleryReview photos={gallery} removed={removedGallery} files={galleryFiles} />}
      {!creating && 'email' in patch && <p className="pp-notice">This changes the player record email only, as in the existing admin. It does not migrate their sign-in account or email-linked registrations.</p>}
      <p>Confirm saves only the changes shown above.</p></> : <fieldset disabled={busy || uploading}>
      <section><div className="pp-personal-heading"><h3>Personal details</h3>{!creating && <div className="pp-personal-actions">
        <button ref={privateAction} type="button" className="ap-secondary" onClick={() => openPrivate('details')}>Private details</button>
        {canManageIdentity && scopeId === 'all' && <button ref={identityAction} type="button" className="ap-secondary"
          onClick={() => openPrivate('identity')}>ID or passport</button>}
      </div>}</div>
      {!creating && <div className="pp-private-save-status" role="status">{privateNotice}</div>}
      <div className="pp-form-grid">{input('name')}{input('email', 'email')}{input('contact_number', 'tel')}{input('instagram_link')}{input('nationality')}{select('gender', ['Male', 'Female'])}{input('age_group')}
        {creating && <>
          <label>ID or passport number (private)<input type="text" name="identity" required autoComplete="off" maxLength={50}
            value={draft.identity || ''} onChange={e => change('identity', e.target.value)} /></label>
          <label>Date of birth (private)<input name="birth" type="date" required min="1900-01-01" max={profileToday()}
            value={draft.birth || ''} onChange={e => change('birth', e.target.value)} /></label>
          <label>Age<output>{ageFromBirthDate(draft.birth) ?? 'Enter a birth date'}</output></label>
        </>}
      </div></section>
      <section><h3>Playing profile</h3><div className="pp-form-grid">
        {select('category', PLAYING_LEVELS, 'Select playing level')}
        {select('region', REGIONS, 'Select Region')}{input('level')}
        {!actingForPlayer && (creating ? playerTeamsAvailable : Object.hasOwn(original, 'player_team')) && (
          <label>Player team<SearchableDropdown name="player_team" aria-label="Player team" value={draft.player_team}
            disabled={!canEditTeam} aria-describedby={canEditTeam ? undefined : 'preview-player-team-permission'}
            onChange={event => { if (canEditTeam) change('player_team', event.target.value); }}>
            <option value="">No team</option>
            {Object.entries(ADMIN_PLAYER_TEAMS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </SearchableDropdown>{!canEditTeam && <small id="preview-player-team-permission">Only super admins can change the team.</small>}</label>
        )}
        <label>Playing hand<SearchableDropdown value={draft.playing_hand || ''} onChange={e => change('playing_hand', e.target.value)}><option value="">Not set</option><option value="right">Right-handed</option><option value="left">Left-handed</option></SearchableDropdown></label>
        <label>Court side<SearchableDropdown value={draft.court_side || ''} onChange={e => change('court_side', e.target.value)}><option value="">Not set</option><option value="left">Left</option><option value="right">Right</option><option value="either">Either</option></SearchableDropdown></label>
        <div><label>Racket brand<SearchableDropdown name="racket_brand" value={BRANDS.includes(draft.racket_brand) ? draft.racket_brand : draft.racket_brand ? 'Other' : ''} onChange={e => change('racket_brand', e.target.value)}><option value="">Select Brand</option>{[...BRANDS, 'Other'].map(value => <option key={value}>{value}</option>)}</SearchableDropdown></label>{draft.racket_brand && !BRANDS.includes(draft.racket_brand) && <label>Specify brand<input required name="custom_racket_brand" value={draft.racket_brand === 'Other' ? '' : draft.racket_brand} onChange={e => change('racket_brand', e.target.value || 'Other')}/></label>}</div>
        <div className="pp-wide"><label>Home club<SearchableDropdown name="club_id" disabled={!!clubError} value={draft.club_id || (draft.home_club ? 'Other' : '')} onChange={e => { const selected = clubs.find(club => String(club.id) === e.target.value); setDraft(current => ({ ...current, club_id: selected?.id ?? e.target.value, home_club: e.target.value ? current.home_club : '' })); }}><option value="">Select club</option>{draft.club_id && draft.club_id !== 'Other' && !clubs.some(club => String(club.id) === String(draft.club_id)) && <option value={draft.club_id}>{original.home_club || 'Current club'}</option>}{clubs.map(club => <option value={club.id} key={club.id}>{club.name}</option>)}<option value="Other">Other (Type your own)</option></SearchableDropdown></label>{clubError && <p role="status">{clubError}</p>}{(draft.club_id === 'Other' || (!draft.club_id && draft.home_club)) && <label>Specify club name<input required name="home_club" value={draft.home_club || ''} onChange={e => setDraft(current => ({ ...current, club_id: 'Other', home_club: e.target.value }))}/></label>}</div>
      </div></section>
      {!actingForPlayer && <section><h3>Rankings</h3><div className="pp-form-grid">{input('rank_label')}{input('points', 'number')}{input('win_rate')}</div></section>}
      <section><h3>Photo & biography</h3><div className="pp-profile-photo">{draft.image_url ? <img src={draft.image_url} width="96" height="96" alt="Player photo preview"/> : <span>No photo</span>}<div><label>{uploading ? 'Uploading photo…' : 'Upload photo'}<input type="file" accept="image/*" disabled={creating} onChange={upload}/></label>{draft.image_url && <button type="button" className="ap-secondary" onClick={() => change('image_url', '')}>Remove photo</button>}</div></div><label>Photo URL<input name="image_url" type="url" value={draft.image_url || ''} onChange={e => change('image_url', e.target.value)}/></label>{photoNotice && <p role="status">{photoNotice}</p>}<label>Sponsors (comma separated)<input name="sponsors" value={draft.sponsors || ''} onChange={e => change('sponsors', e.target.value)}/></label><label>Biography<textarea name="bio" rows={4} value={draft.bio || ''} onChange={e => change('bio', e.target.value)}/></label></section>
      {!creating && <section className="pp-gallery" aria-label="Gallery photos">
        <div className="pp-gallery-heading"><h3>Gallery photos</h3><span aria-live="polite">{galleryCount} of {MAX_PLAYER_GALLERY_PHOTOS} photos</span></div>
        {gallery.length > 0 && <ul className="pp-gallery-items">{gallery.map((url, index) => <li key={index}>
          <GalleryPreview url={url} position={index + 1} />
          <span>Gallery photo {index + 1}</span>
          {removedGallery.includes(index)
            ? <button type="button" className="ap-secondary" disabled={galleryFiles.length > 0 && galleryCount >= MAX_PLAYER_GALLERY_PHOTOS} aria-label={`Keep gallery photo ${index + 1}`} onClick={() => setRemovedGallery(current => current.filter(position => position !== index))}>Keep photo</button>
            : <button type="button" className="ap-secondary" aria-label={`Remove gallery photo ${index + 1}`} onClick={() => setRemovedGallery(current => [...current, index])}>Remove photo</button>}
        </li>)}</ul>}
        {galleryFiles.length > 0 && <ul className="pp-gallery-files">{galleryFiles.map((file, index) => <li key={index}>
          <span>{file.name}</span><button type="button" className="ap-secondary" aria-label={`Remove staged upload ${file.name}`} onClick={() => setGalleryFiles(current => current.filter((_, position) => position !== index))}>Remove</button>
        </li>)}</ul>}
        {galleryCount < MAX_PLAYER_GALLERY_PHOTOS && <label>Add gallery photos<input name="gallery_photos" type="file" multiple accept={playerGalleryAccept} onChange={stageGallery} /></label>}
      </section>}
      {!actingForPlayer && <section><h3>Account approval</h3><label className="pp-profile-checkbox"><input type="checkbox" name="approved" checked={draft.approved} onChange={e => change('approved', e.target.checked)}/>Approved</label><p>Manage licence coverage in the licence register.</p>{!creating && canManageLicences && <Link className="pp-profile-licence-link" to={`/admin/licenses?license_player=${encodeURIComponent(player.id)}`}>Open player licences</Link>}</section>}
    </fieldset>)}
    <footer className="pp-actions"><button type="button" className="ap-secondary" disabled={busy || uploading} onClick={close}>Close</button>{review && !blocked && <button type="button" className="ap-secondary" disabled={busy} onClick={() => setReview(false)}>Back to editing</button>}<button className="ap-primary" disabled={!draft || busy || uploading || blocked}>{busy ? 'Saving…' : review ? (creating ? 'Create player profile' : 'Confirm profile changes') : 'Review changes'}</button></footer>
  </form></Dialog>;
}
