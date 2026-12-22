import { DUMMY_EVENT_PLAYER_DOMAIN } from '../../supabase/functions/_shared/dummyEventPlayer.js';

export { isDummyEventPlayerEmail } from '../../supabase/functions/_shared/dummyEventPlayer.js';

export async function canAddEventDummyPlayers(client, eventId) {
    const id = Number(eventId);
    if (!Number.isSafeInteger(id) || id <= 0) return false;
    try {
        const { data, error } = await client.rpc('can_add_event_dummy_players', { p_event_id: id });
        return !error && data === true;
    } catch {
        return false;
    }
}

export function createDummyEventPlayer(name) {
    const fullName = name.trim();
    if (!fullName) throw new Error('Enter the dummy player’s name');
    return { name: fullName, email: `${crypto.randomUUID()}@${DUMMY_EVENT_PLAYER_DOMAIN}` };
}
