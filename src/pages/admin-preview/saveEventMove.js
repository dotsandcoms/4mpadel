import { supabase } from '../../supabaseClient';
import { moveEventEntries } from '../../utils/moveEventEntries';
import { sendEmail } from '../../utils/emails';
import { readAll } from './playersData';
import { isExactMovePair } from './registrationTeamManagement.js';

const entryReviewKeys = ['email', 'division', 'division_id', 'partner_email', 'status', 'payment_status'];
const pairReviewKeys = [...entryReviewKeys, 'event_id', 'full_name', 'partner_name'];
const matchesReview = (current, reviewed, keys) => current
  && keys.every(key => (current[key] ?? null) === (reviewed[key] ?? null));

export async function saveEventMove({ event, team, targetId, stayingPlayer, expectedFees, client = supabase, session, scopeId = 'all' }) {
  if (scopeId !== 'all') throw new Error('Open this event in the platform workspace before moving entries.');
  const { data: auth, error: authError } = await client.auth.getUser();
  if (session && auth?.user?.id !== session.user?.id) throw new Error('The signed-in account changed. Reopen this event.');
  if (authError || !auth?.user?.email) throw new Error('Sign in before moving entries.');
  const { data: permission, error } = await client.from('admin_sidebar_permissions').select('role').eq('email', auth.user.email).maybeSingle();
  if (error || permission?.role !== 'super_admin') throw new Error('A verified super-admin account is required.');
  const [registrations, divisions] = await Promise.all([
    readAll(() => client.from('event_registrations').select('*').eq('event_id', event.id).order('id')),
    readAll(() => client.from('tournament_divisions').select('*').eq('event_id', event.id).order('id')),
  ]);
  const playersToMove = team.map(row => registrations.find(reg => String(reg.id) === String(row.id)));
  if (!team.length || team.length > 2 || new Set(team.map(row => row.id)).size !== team.length
    || playersToMove.some((row, i) => !matchesReview(row, team[i], stayingPlayer ? pairReviewKeys : entryReviewKeys))) {
    throw new Error('The entries have changed. Close and refresh before moving.');
  }
  const currentPartner = stayingPlayer ? registrations.find(row => String(row.id) === String(stayingPlayer.id)) : null;
  if (stayingPlayer) {
    if (playersToMove.length !== 1 || !matchesReview(currentPartner, stayingPlayer, pairReviewKeys)
      || !isExactMovePair([playersToMove[0], currentPartner], registrations, divisions)) {
      throw new Error('The pair has changed. Close and refresh before moving a player.');
    }
  }
  const targetDiv = divisions.find(row => String(row.id) === String(targetId));
  return moveEventEntries({ client, event, registrations, divisions, playersToMove, stayingPlayer: currentPartner, targetDiv, expectedFees, sendEmail });
}
