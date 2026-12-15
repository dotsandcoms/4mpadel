import { verifySelectedPlayer } from './playerAccountActions';
import { verifyEventOperationAccess } from './eventOperationAccess';
import { readAll } from './playersData';
import { saveEventEntry } from './saveEventEntry';

export const rankingKey = row => [row.org, row.age_group, row.match_type].join('|');
export const rankingTitle = row => [row.org, row.age_group || 'Open', row.match_type].filter(Boolean).join(' · ');

// The live profile stores the chosen row as its display ranking. Never accept a custom points value.
export async function choosePlayerRanking(client, player, choice, context) {
  const fields = 'id,name,email,rankings,rank_label,points,active_ranking_label,preferred_ranking';
  const current = await verifySelectedPlayer(client, player, context, fields);
  const matches = (Array.isArray(current.rankings) ? current.rankings : [])
    .filter(row => row && rankingKey(row) === rankingKey(choice));
  const row = matches[0];
  if (matches.length !== 1 || !row.org || !String(row.rank ?? '').trim()
    || row.points == null || String(row.points).trim() === '' || !Number.isSafeInteger(Number(row.points)) || Number(row.points) < 0
    || String(row.rank) !== String(choice.rank) || String(row.points) !== String(choice.points)
    || current.preferred_ranking !== player.preferred_ranking || current.rank_label !== player.rank_label
    || current.points !== player.points) {
    throw Error('The rankings changed. Reopen My Rankings and review the current standings.');
  }
  const patch = {
    preferred_ranking: rankingKey(row),
    rank_label: String(row.rank),
    active_ranking_label: row.org + ' - ' + (row.age_group || 'Open'),
    points: Number(row.points),
  };
  if (!context.isCurrent()) throw Error('The player view changed. Reopen My Rankings.');
  let query = client.from('players').update(patch).eq('id', current.id);
  for (const key of ['email', 'preferred_ranking', 'rank_label', 'points']) {
    query = current[key] == null ? query.is(key, null) : query.eq(key, current[key]);
  }
  const { data, error } = await query.select('id,preferred_ranking,rank_label,active_ranking_label,points').single();
  if (error || String(data?.id) !== String(current.id) || Object.entries(patch).some(([key, value]) => data[key] !== value)) {
    throw Error('Could not confirm the primary ranking. Refresh the player before trying again.');
  }
  return patch;
}

const acceptsEntries = event => event.is_manual === true && !event.cancelled_at && event.event_status !== 'cancelled';
const eventFields = 'id,event_name,slug,venue,city,start_date,end_date,is_manual,cancelled_at,event_status,allow_payments,payment_method';

export async function entryEvents(client, player, context, signal) {
  await verifySelectedPlayer(client, player, context);
  const rows = await readAll(() => client.from('calendar').select(eventFields)
    .eq('is_manual', true).is('cancelled_at', null).order('start_date', { ascending: false }).order('id'), signal);
  return rows.filter(acceptsEntries);
}

export async function entryDivisions(client, event, context, signal) {
  const { event: fresh } = await verifyEventOperationAccess({
    client, eventId: event.id, expectedUserId: context.userId, scopeId: context.scopeId, signal,
  });
  if (!acceptsEntries(fresh)) throw Error('This event no longer accepts staff registrations.');
  const rows = await readAll(() => client.from('tournament_divisions')
    .select('id,event_id,name,entry_fee,is_active').eq('event_id', event.id).order('id'), signal);
  return rows.filter(row => String(row.event_id) === String(event.id) && row.is_active !== false);
}

export async function registerForPlayer(client, player, context, event, draft) {
  const first = draft.players[0];
  if (!player.email?.trim() || String(first?.id) !== String(player.id) || first.email !== player.email) {
    throw Error('The selected player changed. Reopen registration.');
  }
  return saveEventEntry(event, draft, {
    client, session: { user: { id: context.userId } }, scopeId: context.scopeId,
    beforeSave: async () => {
      const { data, error } = await client.from('calendar').select(eventFields).eq('id', event.id).single();
      if (error || !data || !acceptsEntries(data) || Object.keys(event).some(key => event[key] !== data[key])) {
        throw Error('The event changed. Reopen registration to check the details.');
      }
      await verifySelectedPlayer(client, player, context);
    },
  });
}
