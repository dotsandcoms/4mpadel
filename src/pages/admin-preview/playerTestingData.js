import { readPlayerUpcomingFixtures } from '../../../mobile/src/lib/player-upcoming-fixtures.ts';
import { buildProfileTournaments, readProfileSavedParticipation } from '../../utils/profileTournamentSources';
import { readPublicProfileHistory } from '../../utils/publicProfileHistory';
import { verifyPlayerAccountAccess, verifySelectedPlayer } from './playerAccountActions';
import { readAll } from './playersData';

const fields = 'id,name,email,image_url,home_club,category,region,bio,rank_label,points,license_type,paid_registration,rankedin_id,rankings,preferred_ranking,playing_hand,court_side';
const calendar = 'calendar(id,slug,event_name,start_date,end_date,venue,is_league,is_quick_event,rankedin_id,rankedin_url)';
const normalise = value => String(value || '').trim().toLowerCase();

async function eventsFor(client, profile, signal) {
  const email = normalise(profile.email);
  const literal = email.replace(/[\\%_]/g, '\\$&');
  const registrations = field => readAll(() => client.from('event_registrations')
    .select('id,event_id,division,email,partner_email,payment_status,partner_payment_status,status,' + calendar)
    .ilike(field, literal).neq('status', 'withdrawn').order('id'), signal);
  const [own, partner, archived] = await Promise.all([
    email ? registrations('email') : [],
    email ? registrations('partner_email') : [],
    profile.rankedin_id ? readProfileSavedParticipation(client, profile, signal).catch(() => []) : [],
  ]);
  const linked = row => row.calendar && String(row.calendar.id) === String(row.event_id);
  const localRegs = [...own, ...partner].filter(row => linked(row) && row.status !== 'withdrawn'
    && [normalise(row.email), normalise(row.partner_email)].includes(email));
  // Saved schedules are private to the player. Include only registrations and published participation.
  const events = await buildProfileTournaments(client, { ...profile, email }, { localRegs, scheduleRows: [], participants: [] }, [], signal, archived);
  // A pair may have separate rows. Point at the selected player's own entry first.
  const entries = new Map();
  for (const row of localRegs) {
    if (row.id == null || entries.has(String(row.id))) continue;
    const own = normalise(row.email) === email;
    entries.set(String(row.id), {
      eventId: String(row.event_id), id: row.id, division: row.division, own,
      canResolve: own && row.status === 'registered' && ['pending', 'unpaid', 'failed'].includes(row.payment_status),
    });
  }
  for (const event of [...events.upcoming, ...events.past]) {
    const rows = [...entries.values()].filter(row => row.eventId === String(event.db_id));
    event.entries = rows.filter(row => row.own || !rows.some(own => own.own && own.division === row.division));
  }
  return events;
}

async function matchesFor(client, profile, signal) {
  const [fixtures, history] = await Promise.all([
    readPlayerUpcomingFixtures(client, profile.id, signal),
    readPublicProfileHistory({ client, playerId: profile.id, rankedinId: profile.rankedin_id, signal }),
  ]);
  return { upcoming: fixtures?.fixtures || [], history };
}

async function paymentsFor(client, profile, signal) {
  const { data, error } = await client.from('payments')
    .select('id,event_id,player_id,payment_type,status,amount,created_at,calendar(event_name)')
    .eq('player_id', profile.id).order('created_at', { ascending: false }).limit(50).abortSignal(signal);
  if (error) throw error;
  return data.filter(row => String(row.player_id) === String(profile.id));
}

async function licencesFor(client, profile, signal) {
  const rows = await readAll(() => client.from('temporary_licenses')
    .select('id,player_id,event_id,event_name,event_date,revoked_at').eq('player_id', profile.id)
    .is('revoked_at', null).order('id'), signal);
  return rows.filter(row => String(row.player_id) === String(profile.id) && !row.revoked_at);
}

const readers = { 'My Events': eventsFor, 'My Matches': matchesFor, 'My Profile': licencesFor, Payments: paymentsFor };

// Use the operator's client throughout. The selected record is a filter, never an auth identity.
export async function readPlayerSection(client, player, context, tab, signal) {
  if (!Number.isSafeInteger(Number(player.id)) || Number(player.id) <= 0) throw Error('Invalid player.');
  const profile = await verifySelectedPlayer(client, player, context, fields);
  const read = readers[tab];
  if (!read) return { profile };
  let content;
  try {
    content = await read(client, profile, signal);
  } catch {
    throw Error('Could not load ' + tab + '. Please try again.');
  }
  await verifyPlayerAccountAccess(client, context);
  return { profile, content };
}
