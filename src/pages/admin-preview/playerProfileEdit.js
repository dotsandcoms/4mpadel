import { playingLevel } from '../../utils/playingLevel.js';
import { ADMIN_PLAYER_TEAMS } from '../../utils/adminPlayerProfile.admin.js';
import { MAX_PLAYER_GALLERY_PHOTOS } from '../../utils/playerGallery.js';
import { verifyPlayerAccountAccess, verifyPlayerEditAccess } from './playerProfileAccess.js';
import { resizeProfilePhoto, uploadPreparedPlayerPhoto } from './playerProfilePhoto.js';

// Field mappings and conversions mirror CURRENT MAIN PlayerManager.handleEdit /
// handleSubmit. This helper does not send invitations or alter auth identities.
// Licence flags are server-maintained projections, not editable profile fields.
export const PROFILE_FIELDS = ['name', 'rank_label', 'points', 'win_rate', 'image_url', 'home_club', 'club_id', 'age_group', 'category', 'level', 'nationality', 'bio', 'sponsors', 'contact_number', 'email', 'gender', 'approved', 'region', 'racket_brand', 'playing_hand', 'court_side', 'instagram_link'];
const editableSelection = ['id', ...PROFILE_FIELDS, 'age', 'additional_images'].join(',');

export const playerGalleryAccept = 'image/jpeg,image/png,image/webp';
const galleryTypes = playerGalleryAccept.split(',');

export function readPlayerGallery(value) {
  try {
    const records = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(records) ? records : [];
  } catch {
    return [];
  }
}

export function planPlayerGallery(original, { removed = [], files = [] } = {}) {
  const photos = readPlayerGallery(original);
  if (removed.some(index => !Number.isInteger(index) || index < 0 || index >= photos.length)) {
    throw new Error('A gallery photo changed. Close and reopen the profile.');
  }
  const remaining = photos.filter((_, index) => !removed.includes(index));
  const available = Math.max(0, MAX_PLAYER_GALLERY_PHOTOS - remaining.length);
  if (files.length > available) throw new Error(`Choose up to ${available} more gallery photos.`);
  if (files.some(file => !galleryTypes.includes(file?.type) || !Number.isFinite(file.size) || file.size <= 0)) {
    throw new Error('Choose non-empty JPEG, PNG or WebP photos.');
  }
  return { remaining, files, changed: Boolean(removed.length || files.length) };
}
export function createPlayerProfileDraft(player) {
  let sponsors = player.sponsors || '';
  if (sponsors) {
    try { const parsed = JSON.parse(sponsors); sponsors = Array.isArray(parsed) ? parsed.join(', ') : sponsors; } catch { /* Source accepts legacy comma text. */ }
  }
  return {
    ...Object.fromEntries(PROFILE_FIELDS.map(key => [key, player[key] || ''])),
    category: playingLevel(player.category),
    name: player.name || '', points: player.points ?? '', player_team: player.player_team || '',
    home_club: player.club_id ? '' : (player.home_club || ''),
    club_id: player.club_id || '', sponsors,
    approved: player.approved !== false,
  };
}
export function profilePatch(original, draft, clubs = []) {
  if (!String(draft.name || '').trim()) throw new Error('Player name is required.');
  const initial = createPlayerProfileDraft(original), patch = {};
  const changed = key => Object.hasOwn(draft, key) && String(draft[key] ?? '') !== String(initial[key] ?? '');
  for (const key of PROFILE_FIELDS) {
    if (['club_id', 'home_club'].includes(key) || !changed(key)) continue;
    if (key === 'points') patch.points = parseInt(draft.points) || 0;
    else if (key === 'sponsors') patch.sponsors = JSON.stringify(String(draft.sponsors || '').split(',').map(value => value.trim()).filter(Boolean));
    else if (key === 'approved') {
      if (typeof draft[key] !== 'boolean') throw new Error(`${key} must be a checkbox value.`);
      patch[key] = draft[key];
    } else if (['playing_hand', 'court_side'].includes(key)) {
      const allowed = key === 'playing_hand' ? ['right', 'left'] : ['left', 'right', 'either'];
      if (draft[key] && !allowed.includes(draft[key])) throw new Error('Select a supported playing preference.');
      patch[key] = draft[key] || null;
    } else patch[key] = draft[key];
  }
  if (changed('player_team')) {
    if (draft.player_team && !Object.hasOwn(ADMIN_PLAYER_TEAMS, draft.player_team)) throw new Error('Choose a listed player team.');
    patch.player_team = draft.player_team || null;
  }
  if (changed('club_id') || changed('home_club')) {
    const clubId = draft.club_id ?? initial.club_id;
    const club = clubId && clubId !== 'Other' ? clubs.find(row => String(row.id) === String(clubId)) : null;
    if (clubId && clubId !== 'Other' && !club) throw new Error('The selected club is unavailable. Reload the club list before saving.');
    patch.club_id = clubId === 'Other' ? null : (clubId || null);
    patch.home_club = clubId === 'Other' ? draft.home_club : (club ? club.name : '');
  }
  // Source defaults must not normalize untouched nulls/legacy values. Also omit
  // changes such as typing "001" for an existing numeric points value of 1.
  return Object.fromEntries(Object.entries(patch).filter(([key, value]) => value !== original[key]));
}
export async function loadEditablePlayer(client, id, context) {
  await verifyPlayerEditAccess(client, context);
  const read = fields => client.from('players').select(fields).eq('id', id).single();
  const withTeam = await read(`${editableSelection},player_team`);
  const { data, error } = withTeam.error?.code === '42703' ? await read(editableSelection) : withTeam;
  if (error || !data || String(data.id) !== String(id)) throw new Error('The player profile could not be loaded.');
  if (context?.actingFor && (data.name !== context.actingFor.name || data.email !== context.actingFor.email)) {
    throw new Error('The player record changed. Close and reopen the player view.');
  }
  return data;
}

async function clearUnusedPhotos(client, storage, paths, actor) {
  try {
    const { data: session, error: authError } = await client.auth.getUser();
    if (authError || session?.user?.id !== actor.id || session.user.email !== actor.email) return false;
    const { data, error } = await storage.remove(paths);
    return !error && Array.isArray(data) && paths.every(path => data.some(item => item?.name === path));
  } catch {
    return false;
  }
}

const sameProfileValue = (key, left, right) => key === 'additional_images'
  ? JSON.stringify(left) === JSON.stringify(right)
  : left === right;

export async function savePlayerProfile(client, original, draft, clubs = [], context, galleryChanges) {
  const patch = profilePatch(original, draft, clubs);
  const gallery = planPlayerGallery(original.additional_images, galleryChanges);
  const fresh = await loadEditablePlayer(client, original.id, context);
  const keys = Object.keys(patch);
  if (context?.actingFor && keys.some(key => ['email', 'approved', 'rank_label', 'points', 'win_rate', 'player_team'].includes(key))) {
    throw new Error('Use the player directory to manage account settings.');
  }
  const canSaveTeam = Object.hasOwn(original, 'player_team') && Object.hasOwn(fresh, 'player_team');
  const editingTeam = Object.hasOwn(patch, 'player_team');
  if (editingTeam && !canSaveTeam) {
    throw new Error('Player team editing is not available. Close and reopen the profile.');
  }
  if (gallery.changed) keys.push('additional_images');
  const coupledFields = [['club_id', 'home_club']];
  const guardKeys = [...new Set([...keys, ...(context?.actingFor ? ['email', 'name'] : []), ...coupledFields.filter(pair => pair.some(key => keys.includes(key))).flat()])];
  const checkFresh = row => {
    if (guardKeys.some(key => !sameProfileValue(key, row[key], original[key]))) {
      throw new Error('This profile changed since opening. Close and reopen before saving.');
    }
  };
  checkFresh(fresh);
  if (!keys.length) return fresh;

  const actor = await verifyPlayerEditAccess(client, context);
  const verifiedContext = context && { ...context, userEmail: actor.email, isCurrent: () => context.isCurrent() };
  if (editingTeam) await verifyPlayerAccountAccess(client, verifiedContext);
  const uploaded = [];
  const storage = gallery.files.length ? client.storage.from('profile-pics') : null;
  let safeToRemove = true;
  try {
    if (gallery.changed) {
      const next = [...gallery.remaining];
      if (gallery.files.length) {
        if (!/^[a-zA-Z0-9_-]+$/.test(String(original.id))) throw new Error('Select a saved player before uploading gallery photos.');
        const images = [];
        for (const file of gallery.files) images.push(await resizeProfilePhoto(file));
        checkFresh(await loadEditablePlayer(client, original.id, verifiedContext));
        for (const image of images) {
          await verifyPlayerEditAccess(client, verifiedContext);
          const path = `players/${original.id}_gallery_${crypto.randomUUID()}.jpg`;
          next.push(await uploadPreparedPlayerPhoto(storage, path, image, path => uploaded.push(path)));
        }
      }
      // Existing web and app clients read both JSON arrays and JSON strings.
      patch.additional_images = typeof original.additional_images === 'string' ? JSON.stringify(next) : next;
      await (editingTeam ? verifyPlayerAccountAccess : verifyPlayerEditAccess)(client, verifiedContext);
    }
    let query = client.from('players').update(patch).eq('id', original.id);
    for (const key of guardKeys) {
      const value = original[key];
      query = value == null ? query.is(key, null)
        : query.eq(key, key === 'additional_images' ? JSON.stringify(value) : value);
    }
    // A missing response can occur after the row already points to a new photo.
    safeToRemove = false;
    const fields = Object.hasOwn(fresh, 'player_team') ? `${editableSelection},player_team` : editableSelection;
    const { data, error } = await query.select(fields).single();
    safeToRemove = /^(22|23|42)\d{3}$/.test(error?.code || '');
    if (error || !data || String(data.id) !== String(original.id)
      || (keys.includes('player_team') && data.player_team !== patch.player_team)
      || (gallery.changed && !sameProfileValue('additional_images', data.additional_images, patch.additional_images))) {
      throw new Error('The save could not be confirmed. Close and reopen before trying again.');
    }
    return data;
  } catch (error) {
    if (safeToRemove && uploaded.length && !await clearUnusedPhotos(client, storage, uploaded, actor)) {
      throw new Error(`${error.message} Storage did not confirm removal of the unused photos.`);
    }
    throw error;
  }
}
