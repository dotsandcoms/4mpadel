import { supabase } from '../../supabaseClient';

export async function verifyQuickRankingChange(eventId) {
    const { data, error } = await supabase.from('player_ranking_points').select('id').eq('event_id', eventId).limit(1);
    if (error || !Array.isArray(data)) throw new Error('Could not check existing awards. Try again before changing SAPA status.');
    if (data.length) throw new Error('This event has already awarded points. Keep the original SAPA settings.');
}

export function quickRankingFields(selection, editing) {
    // Absence means the admin did not touch ranking, including on older events.
    if (!selection) return { event: editing ? {} : { sapa_status: 'None' }, division: {} };
    return {
        event: { sapa_status: selection.name, points: selection.points ?? null },
        division: { ranking_tier_id: selection.tierId ?? null, ranking_category: selection.category ?? null },
    };
}
