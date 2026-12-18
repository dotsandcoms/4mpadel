import { rankingDivisions } from '../../mobile/src/lib/website/ranking-tiers.ts';

const key = value => String(value ?? '').trim().toLowerCase();
const fullTournament = event => !event.is_weekly && !event.is_league && !event.is_quick_event;
export const isSapaCommunityTier = tier => ['bronze', 'silver'].includes(key(tier));
export const sapaCategoryLabel = category => rankingDivisions[Number(category) - 1]
    ? `Category ${Number(category)} · ${rankingDivisions[Number(category) - 1]}` : 'Not selected';
export const categoryChoices = rankingDivisions.map((_, index) => sapaCategoryLabel(index + 1));
export const validSapaCategory = value => ['1', '2', '3'].includes(String(value));
export const activeDivision = division => division.is_active !== false && !division.cancelled_at;

export function requiresTourLicence(event) {
    return fullTournament(event) && (event.is_sapa_pro_tour === true
        || ['gold', 'super gold', 's gold', 'major'].includes(key(event.sapa_status)));
}

// Existing public events keep their original approval and points configuration.
// New tournaments and tier changes enter federation review.
export function sapaSubmission(form, previous, divisions, federations, removed = []) {
    const same = previous?.id && fullTournament(previous) && key(previous.sapa_status) === key(form.sapa_status);
    const managed = Boolean(fullTournament(form) && isSapaCommunityTier(form.sapa_status)
        && (!same || previous.sapa_sanction_key || previous.sanction_status !== 'approved'
            || (!previous.is_visible && previous.federation_sanction_status !== 'approved')));
    const federation = federations.find(f => key(f.slug) === 'sapa')
        ?? federations.find(f => !f.slug && key(f.short_name) === 'sapa');
    const active = divisions.filter(d => activeDivision(d) && d.name?.trim());
    const submitted = same && previous.federation_sanction_status === 'approved'
        && previous.sanction_status === 'approved' && !removed.length
        && active.every(d => d.id && String(d.requested_ranking_category) === String(d.originalCategory));
    const needsReview = managed && !submitted;
    const missing = active.find(d => !validSapaCategory(d.requested_ranking_category));
    const error = !needsReview ? '' : !federation ? 'SAPA could not be loaded. Refresh before submitting.'
        : !active.length ? 'Add an active division before requesting SAPA approval.'
        : missing ? `Choose a SAPA category for ${missing.name}.` : '';
    return { managed, needsReview, federation, error };
}

export function prepareSapaRequest(payload, request, mode) {
    if (!request.needsReview) return;
    // The final submission runs after the last division write. A failed save stays private.
    Object.assign(payload, {
        federation_id: request.federation?.id ?? null,
        sanction_requested: true,
        federation_sanction_status: mode === 'publish' ? 'pending' : 'not_requested',
        sanction_status: mode === 'publish' ? 'pending' : 'draft',
        is_visible: false,
    });
}

export async function submitSapaRequest(client, eventId, payload, organisationId) {
    let query = client.from('calendar').update({
        sanction_requested: true, federation_sanction_status: 'pending', sanction_status: 'pending', is_visible: false,
    }).eq('id', eventId).eq('sapa_status', payload.sapa_status).eq('federation_id', payload.federation_id)
        .eq('sanction_status', 'draft');
    if (organisationId) query = query.eq('organisation_id', organisationId);
    const { data, error } = await query.select('sanction_status,federation_sanction_status,is_visible,sapa_sanction_key').maybeSingle();
    if (error || !data?.sapa_sanction_key || data.sanction_status !== 'pending'
        || data.federation_sanction_status !== 'pending' || data.is_visible !== false) {
        throw new Error(error?.message || 'SAPA submission was not confirmed. Reopen the draft and check the divisions.');
    }
    Object.assign(payload, data);
}
