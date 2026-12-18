import { birthDateError } from '../../utils/profileDetails.js';
import { FOURM_PUBLIC_ORIGIN } from '../../constants/site.js';
import { PROFILE_FIELDS, profilePatch } from './playerProfileEdit.js';
import { readAll } from './playersData.js';
import { verifyPlayerAccountAccess } from './playerProfileAccess.js';
import { playerPasswordError } from '../../../supabase/functions/_shared/player-password.mjs';

export { verifyPlayerAccountAccess } from './playerProfileAccess.js';

// Current PlayerManager creates a profile row, not an Auth account or invitation.
export function playerCreationPayload(draft, clubs = []) {
  const payload = profilePatch({}, draft, clubs);
  const fields = Object.hasOwn(payload, 'player_team') ? [...PROFILE_FIELDS, 'player_team'] : PROFILE_FIELDS;
  return Object.fromEntries(fields.map(key => [key, key in payload ? payload[key] : key === 'points' ? 0 : key === 'sponsors' ? '[]' : key === 'club_id' || ['playing_hand', 'court_side'].includes(key) ? null : key === 'approved' ? true : '']));
}
export function validateNewPlayerIdentity(draft) {
  if (!draft.identity?.trim() || draft.identity.trim().length > 50) throw new Error('Enter an ID or passport number.');
  const issue = birthDateError(draft.birth);
  if (issue) throw new Error(issue);
}

export async function createPlayerAccountProfile(client, draft, clubs, context) {
  validateNewPlayerIdentity(draft);
  const payload = playerCreationPayload(draft, clubs);
  await verifyPlayerAccountAccess(client, context);
  if (!context.isCurrent()) throw new Error('The account context changed. Reopen this action.');
  const created = await client.rpc('admin_create_player', {
    p_profile: payload, p_identity: draft.identity.trim(), p_birth: draft.birth,
  });
  if (created.error || !created.data || !context.isCurrent()) throw new Error('Creation could not be confirmed. Refresh the directory before trying again.');
  const { data, error } = await client.from('players').select(['id', 'age', 'created_at', ...Object.keys(payload)].join(',')).eq('id', created.data).single();
  if (error || String(data?.id) !== String(created.data) || !/^[1-9]\d*$/.test(String(data?.id)) || !Number.isSafeInteger(Number(data.id)) || Object.entries(payload).some(([key, value]) => data[key] !== value)) throw new Error('Creation could not be confirmed. Close and refresh the directory before trying again to avoid a duplicate.');
  return data;
}

export async function sendPlayerLoginInvitation(client, player, context) {
  const fresh = await verifySelectedPlayer(client, player, context);
  const email = String(fresh.email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('A valid player email is required.');
  return requestProfileSetupLink(client, email);
}

export async function requestProfileSetupLink(client, email) {
  const result = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: `${FOURM_PUBLIC_ORIGIN}/profile?new_invite=true` } });
  if (result.error || result.data?.error) throw new Error('The invitation request could not be confirmed. Check before sending again; it may already have been processed.');
  return { accepted: true };
}

export async function verifySelectedPlayer(client, player, context, fields = 'id,name,email') {
  await verifyPlayerAccountAccess(client, context);
  const { data, error } = await client.from('players').select(fields).eq('id', player.id).single();
  if (error || !data || String(data.id) !== String(player.id) || data.name !== player.name || data.email !== player.email) {
    throw new Error('This player record changed. Close and reopen the action.');
  }
  await verifyPlayerAccountAccess(client, context);
  return data;
}

export async function readPlayerAccountPreview(client, player, context, signal) {
  const fields = 'id,name,email,home_club,category,region,bio,rank_label,points,license_type,paid_registration,rankedin_id';
  const profile = await verifySelectedPlayer(client, player, context, fields);
  const email = String(profile.email || '').trim().toLowerCase();
  const literal = email.replace(/[\\%_]/g, '\\$&');
  const registrationFields = 'id,event_id,email,partner_email,division,payment_status,partner_payment_status,status,calendar(id,event_name,start_date)';
  const registrationsFor = field => readAll(() => client.from('event_registrations')
    .select(registrationFields).ilike(field, literal).neq('status', 'withdrawn').order('id'), signal);
  const [own, partner, licenses] = await Promise.all([
    email ? registrationsFor('email') : [],
    email ? registrationsFor('partner_email') : [],
    readAll(() => client.from('temporary_licenses').select('id,event_id,event_name,event_date').eq('player_id', profile.id).is('revoked_at', null).order('id'), signal),
  ]);
  await verifyPlayerAccountAccess(client, context);
  const entries = new Map();
  for (const [rows, field, statusField] of [[own, 'email', 'payment_status'], [partner, 'partner_email', 'partner_payment_status']]) {
    for (const row of rows) {
      if (row[field]?.trim().toLowerCase() !== email || row.status === 'withdrawn' || !row.calendar || String(row.calendar.id) !== String(row.event_id)) continue;
      if (!entries.has(row.id)) entries.set(row.id, { id: row.id, event: row.calendar.event_name, date: row.calendar.start_date, division: row.division, payment: row[statusField] });
    }
  }
  return {
    profile,
    entries: [...entries.values()].sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))),
    licenses,
  };
}

export function playerLoginError(player) {
  if (player?.account_type && player.account_type !== 'player') return 'Only player logins can be reset here.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(player?.email?.trim() || '')) return 'Add a valid email to this player’s profile first.';
  return '';
}

export async function setPlayerPassword(client, player, newPassword, context) {
  const issue = playerLoginError(player) || playerPasswordError(newPassword);
  if (issue) throw new Error(issue);
  const verified = await verifySelectedPlayer(client, player, context);
  if (!context.isCurrent()) throw new Error('The account context changed. Reopen this action.');
  const uncertain = 'Could not confirm the password change. Check with the player before trying again.';
  let result;
  try {
    result = await client.functions.invoke('admin-set-password', {
      body: { playerId: verified.id, email: verified.email.trim(), newPassword, createIfMissing: false },
    });
  } catch { throw new Error(uncertain); }
  // Never display raw Auth or transport errors containing request details.
  const { data, error } = result || {};
  if (error?.context?.status === 401 || error?.context?.status === 403) throw new Error('Sign in again as an authorised super admin.');
  if (error || !context.isCurrent()) throw new Error(uncertain);
  if (data?.code === 'NO_LOGIN' || /^User not found in the Auth system/.test(data?.error)) {
    throw new Error('This player has no login yet. Use Send login invite first.');
  }
  if (data?.code === 'PLAYER_CHANGED') throw new Error('This player record changed. Close and reopen the profile.');
  if (data?.code === 'PROTECTED_ACCOUNT') throw new Error('This account cannot be reset from Players.');
  if (data?.code === 'PASSWORD_REJECTED') {
    const rejected = new Error('Choose a different password that meets the requirements.');
    rejected.code = data.code;
    throw rejected;
  }
  if (data?.error || data?.created !== false || typeof data.userId !== 'string' || !data.userId
    || (data.playerId != null && String(data.playerId) !== String(verified.id))) {
    throw new Error(uncertain);
  }
}

export async function deletePlayerProfile(client, player, context) {
  const verified = await verifySelectedPlayer(client, player, context);
  let query = client.from('players').delete().eq('id', verified.id);
  query = verified.email === null ? query.is('email', null) : query.eq('email', verified.email);
  const { data, error } = await query.select('id').maybeSingle();
  if (error || String(data?.id) !== String(verified.id)) throw new Error('Deletion could not be confirmed. Reload the directory before trying again.');
  return data.id;
}

export async function withPlayerActionDeadline(operation, context, timeoutMs = 30000) {
  let expired = false, timer;
  const guarded = { ...context, isCurrent: () => !expired && context.isCurrent() };
  try {
    return await Promise.race([operation(guarded), new Promise((_, reject) => {
      timer = setTimeout(() => { expired = true; reject(new Error('The request timed out and its outcome is uncertain. Check before reopening; do not resend automatically.')); }, timeoutMs);
    })]);
  } finally { expired = true; clearTimeout(timer); }
}
