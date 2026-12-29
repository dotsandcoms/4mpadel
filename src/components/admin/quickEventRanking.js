import { quickDivisionFields } from './eventDivisions.js';
import { supabase } from '../../supabaseClient';

export async function verifyQuickRankingChange(eventId) {
    const { data, error } = await supabase.from('player_ranking_points').select('id').eq('event_id', eventId).limit(1);
    if (error || !Array.isArray(data)) throw new Error('Could not check existing awards. Try again before changing SAPA status.');
    if (data.length) throw new Error('This event has already awarded points. Keep the original SAPA settings.');
}

// Categories follow names, even when removing a division changes the primary one.
export function selectQuickDivisions(form, divisionNames) {
    const ranking = form.ranking;
    if (!ranking?.categories) return { ...form, divisionNames };
    const categories = Object.fromEntries(Object.entries(ranking.categories)
        .filter(([name]) => divisionNames.includes(name)));
    return { ...form, divisionNames, ranking: { ...ranking, categories } };
}

export function missingPointsCategory({ divisionNames, ranking }) {
    return ranking?.tierId && divisionNames.find(name => !ranking.categories?.[name]?.category);
}

export function quickRankingFields(selection, editing, primaryName) {
    // Absence means the admin did not touch ranking, including on older events.
    if (!selection) return editing ? {} : { sapa_status: 'None' };
    // The calendar has one summary value. Each division has its own points scale.
    return { sapa_status: selection.name, points: selection.categories?.[primaryName]?.points ?? null };
}

export function divisionPointsFields(selection, name) {
    if (!selection) return {};
    return { ranking_tier_id: selection.tierId ?? null, ranking_category: selection.categories?.[name]?.category ?? null };
}

export function quickDivisionRows(form, eventId, fee, selection, licence) {
    return form.divisionNames.map((name, index) => ({
        ...quickDivisionFields(name.trim(), form.savedDivisionName),
        ...divisionPointsFields(selection, name),
        ...(licence != null && { license_required: licence }),
        event_id: eventId, entry_fee: fee, format: form.format, entry_limit: Number(form.max_players),
        scoring_point: 'golden', is_active: true, sort_order: index,
    }));
}
