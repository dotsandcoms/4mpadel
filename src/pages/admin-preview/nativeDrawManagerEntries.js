import { readAll } from './playersData.js';

const legacyEntryFields = 'id,draw_id,source_registration_id,player_one_id,player_two_id,team_name,player_one_name,player_two_name,seed_number,seeding_value,group_id,status,snapshot';

export async function readNativeDrawManagerEntries(client, eventId, drawId, signal) {
  const checkCancelled = () => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); };
  checkCancelled();
  const load = () => client.rpc('native_draw_manager_entries', { p_event: eventId, p_draw: drawId });
  let entries;
  try {
    let request = load();
    if (typeof request.range === 'function') {
      entries = await readAll(() => {
        const page = request ?? load();
        request = null;
        return page;
      }, signal);
    } else {
      const { data, error } = await request;
      if (error) throw error;
      entries = data;
    }
  } catch (error) {
    checkCancelled();
    if (!['PGRST202', '42883'].includes(error?.code)) throw error;
    entries = await readAll(() => client.from('draw_entries').select(legacyEntryFields)
      .eq('draw_id', drawId).order('seed_number').order('id'), signal);
  }
  checkCancelled();
  if (!Array.isArray(entries) || entries.some(entry => entry?.draw_id !== drawId)) {
    throw new Error('The saved entries did not match this draw. Reload before continuing.');
  }
  return entries;
}
