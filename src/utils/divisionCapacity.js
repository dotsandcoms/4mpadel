export { countDivisionPlaces, divisionTeamLimit } from '../../mobile/supabase/functions/_shared/division-capacity.mjs';

// Reserve tournament entries as pending before opening the payment gateway.
// The RPC and database trigger recheck the roster atomically under a lock.
export async function reserveDivisionPlaces(client, rows, soloLinks = []) {
    if (!rows?.length) return;
    const { error } = await client.rpc('reserve_event_registration_places', {
        p_rows: rows,
        p_solo_links: soloLinks,
    });
    if (error?.code === '23505'
        && error.message?.includes('event_registrations_event_id_email_division_key')) {
        throw new Error('You or your partner already have an entry in this division. Refresh the page to review your entries and continue payment.');
    }
    if (error) throw error;
}
