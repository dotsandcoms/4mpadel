import { canScoreNativeDraw, canScoreNativeMatch, canUpdateNativeMatches, hasNativeMatchResult, saveNativeMatchResult, saveReviewedPlate } from '../nativeDrawOperations.js';
import { saveOrganisationDrawOperation } from '../nativeOrganisationDraw.js';
import { canCompleteNativeDraw, nativeCompletionReview } from '../nativeDrawLifecycle.js';
import { bindTournamentEventLicences } from '../eventLicenseData.js';
import { canEnableSilverPlate, prepareLinkedPlate } from '../nativeLinkedPlate.js';
import { isSapaRankingDate, nativeSapaSeedCategory } from '../competition/sapa-main-ranking-edition.ts';
import { canOpenGroupQualification, needsReviewedGroupQualification } from './utils/tournament/draws.js';
import { tournamentWorkflow } from './utils/tournament/workflow.js';
import { publishedBookingEvidence } from './utils/tournament/scheduling.js';
import { createHostScoringAccess } from './hostScoringAccess.js';
import { readPublishedEventPoints } from '../../../utils/publicEventPoints.js';
import { readEventRankingHandoff, readRankingHandoffPage } from './rankingHandoff.js';
import { isFictionalRehearsalEventId, stagingProject } from '../../../utils/adminRehearsalTarget.js';
import { createPublicationRequest } from '../drawPublication.js';

// Exact current MAIN tm_* contracts, isolated from the legacy admin.
const HOST_ROTATION_RESULTS = ['record_rotation_score', 'complete_rotation'];
const HOST_ROTATION_SCHEDULE = ['preview_rotation_schedule', 'apply_rotation_schedule',
    'read_draft_rotation_schedule', 'discard_draft_rotation_schedule'];
const HOST_EVENT_SCHEDULE = ['snapshot', 'save_availability', 'save_schedule', 'publish_schedule'];
const fixedPairRehearsalEvent = import.meta.env?.VITE_ADMIN_REHEARSAL === true
    ? import.meta.env.VITE_ADMIN_REHEARSAL_FIXED_PAIR_EVENT_ID : null;
const fixedPairRehearsalRpc = {
    tm_host_draw_preparation: 'tm_host_fixed_draw_preparation',
    tm_host_schedule: 'tm_host_fixed_court_schedule',
};
const HOST_ACTIONS = new Set(['confirm', 'save_draw', 'publish_draw', 'qualify', ...HOST_ROTATION_RESULTS, ...HOST_ROTATION_SCHEDULE, ...HOST_EVENT_SCHEDULE]);
const scheduleSettings = new Set(['centreCourt', 'duration', 'stageDurations', 'backToBackGroups', 'groupCourts', 'rest', 'finalsTime', 'divisionDays', 'divisionRoles', 'divisionDurations', 'divisionFinalTimes']);
const missingRpc = error => ['PGRST202', '42883'].includes(error?.code);
const isRotation = format => ['americano', 'team_americano'].includes(format);
const CONTEXT_CHANGED = 'Tournament context changed. No further changes were sent.';
const openingSlotKey = slot => `${slot.matchId}:${slot.side}`;
const reviewedResultStatuses = new Map([
    ['played', 'completed'], ['walkover', 'walkover'], ['withdrawal', 'walkover'], ['retirement', 'retired'],
]);
const seedPoints = value => Number.isFinite(value) && value >= 0;
const exactPlayerId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
    && (value.length < 19 || value <= '9223372036854775807');
const FINALISATION_CHANGED = 'Division results changed. Refresh and review the saved results again.';

const recoverableDrawFormats = new Set(['knockout', 'group_only', 'group_knockout']);
const drawReopeningUnavailable = 'Reviewed draw reopening is unavailable on this connection.';
const reopeningCountKeys = ['matchCount', 'bookingCount', 'publishedBookingCount'];
const validDrawReopeningToken = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function canRecoverPublishedDraw(data, draw, allowProjectedEvent) {
    const event = data?.event;
    // The exact platform corrections snapshot omits these fields without Settings access.
    const projectedPublicEvent = allowProjectedEvent && event
        && !Object.hasOwn(event, 'is_manual') && !Object.hasOwn(event, 'is_visible')
        && data.tournamentFinish?.finishedAt === null;
    const publicEvent = projectedPublicEvent || (event?.is_manual === true && event.is_visible === true);
    if (draw?.draw_kind !== 'main' || draw.status !== 'published' || !recoverableDrawFormats.has(draw.format)
        || !draw.published_at || !draw.generated_at || draw.completed_at
        || !publicEvent || event.cancelled_at
        || ['draft', 'pending', 'private', 'cancelled', 'canceled', 'withdrawn', 'archived'].includes(event.event_status?.trim().toLowerCase())
        || (event.registration_access?.trim() || 'public') !== 'public' || (event.sanction_status?.trim() || 'approved') !== 'approved'
        || event.is_quick_event || event.is_league || event.is_weekly || data.tournamentFinish?.finishedAt
        || !data.divisions.some(division => division.id === draw.division_id && division.is_active !== false && !division.cancelled_at)
        || !data.draws.some(row => row.id === draw.id && row.updated_at === draw.updated_at && row.status === draw.status)
        || data.finalisations?.some(row => row.division_id === draw.division_id)
        || data.draws.some(row => row.id !== draw.id && (row.scoring_rules?.parent_draw_id === draw.id
            || (row.division_id === draw.division_id && ['silver', 'bronze'].includes(row.draw_kind))))) return false;

    const confirmation = data.confirmations.find(row => row.division_id === draw.division_id);
    if (!confirmation || draw.scoring_rules?.preparation_revision == null
        || String(confirmation.revision) !== String(draw.scoring_rules.preparation_revision)
        || confirmation.configuration?.format !== draw.format
        || data.entries.filter(entry => entry.draw_id === draw.id).length < 2
        || data.standings?.some(standing => standing.draw_id === draw.id && Number(standing.played) > 0)) return false;

    const matches = data.matches.filter(match => match.draw_id === draw.id);
    const matchIds = new Set(matches.map(match => match.id));
    return matches.length > 0 && !data.sets?.some(set => matchIds.has(set.match_id)) && matches.every(match => {
        if ([match.actual_start, match.actual_finish, match.americano_fixture_key, match.result_summary, match.loser_entry_id]
            .some(value => value != null) || (draw.format !== 'knockout' && match.stage !== 'group')) return false;
        if (['pending', 'scheduled'].includes(match.status)) return match.result_type == null && match.winner_entry_id == null;
        return draw.format === 'knockout' && match.stage === 'knockout' && match.round_number === 1
            && match.status === 'walkover' && match.result_type === 'walkover'
            && Boolean(match.entry_one_id) !== Boolean(match.entry_two_id)
            && match.winner_entry_id === (match.entry_one_id || match.entry_two_id)
            && [match.court_name, match.scheduled_start, match.scheduled_end].every(value => value == null);
    });
}

function drawReopeningMatches(receipt, scope) {
    return receipt?.eventId === String(scope.p_event) && receipt.drawId === scope.p_draw
        && reopeningCountKeys.every(key => Number.isSafeInteger(receipt[key]) && receipt[key] >= 0)
        && receipt.matchCount > 0 && receipt.publishedBookingCount <= receipt.bookingCount;
}

function divisionResultEvidence(data, divisionId, host) {
    if (!data?.event?.id || (!host && !data.capabilities?.includes('corrections'))) throw new Error(FINALISATION_CHANGED);
    const row = tournamentWorkflow(data).rows.find(item => String(item.division.id) === String(divisionId));
    if (!row?.published || !row.complete || row.finalised || (host && row.rotationNeedsCompletion)) throw new Error(FINALISATION_CHANGED);
    const draws = data.draws.filter(draw => String(draw.division_id) === String(divisionId) && draw.status !== 'archived');
    const drawIds = new Set(draws.map(draw => draw.id));
    const matchIds = new Set(row.games.map(match => match.id));
    if (draws.some(draw => String(draw.event_id) !== String(data.event.id))) throw new Error(FINALISATION_CHANGED);
    return JSON.stringify([
        draws.map(draw => JSON.stringify([draw.id, draw.status, draw.format, draw.updated_at,
            draw.scoring_rules?.americano?.fixtures?.map(fixture => [fixture.id, fixture.score])])).sort(),
        row.games.map(match => JSON.stringify([match.id, match.status, match.entry_one_id, match.entry_two_id,
            match.winner_entry_id, match.loser_entry_id, match.result_type, match.result_summary, match.updated_at])).sort(),
        (data.sets || []).filter(set => matchIds.has(set.match_id)).map(set => JSON.stringify([set.match_id, set.set_number,
            set.entry_one_games, set.entry_two_games, set.entry_one_tiebreak, set.entry_two_tiebreak, set.is_match_tiebreak])).sort(),
        (data.standings || []).filter(standing => drawIds.has(standing.draw_id)).map(standing => JSON.stringify([standing.group_id,
            standing.entry_id, standing.position, standing.requires_manual_resolution])).sort(),
    ]);
}

function finalisationReceiptMatches(receipt, eventId, divisionId) {
    return typeof receipt?.eventId === 'string' && receipt.eventId === String(eventId) && receipt.divisionId === divisionId
        && typeof receipt.fingerprint === 'string' && /^[a-f0-9]{32}$/.test(receipt.fingerprint);
}

function reviewedSapaSeeds(review, category, eligible) {
    const entries = review?.entries;
    return review?.category === category && isSapaRankingDate(review.edition)
        && Number.isSafeInteger(review.editionRevision) && review.editionRevision > 0
        && typeof review.reviewToken === 'string' && Boolean(review.reviewToken)
        && Array.isArray(entries) && entries.length > 0 && new Set(entries.map(entry => entry?.registrationId)).size === entries.length
        && entries.every(entry => eligible.has(entry?.registrationId) && seedPoints(entry.points)
            && Array.isArray(entry.players) && entry.players.length === 2 && entry.players.every(player => {
                if (!seedPoints(player?.points)) return false;
                if (player.status === 'ranked') return exactPlayerId(player.playerId);
                if (player.status === 'unranked') return exactPlayerId(player.playerId) && player.points === 0;
                return ['unmatched', 'ambiguous'].includes(player.status) && player.playerId === null && player.points === 0;
            }));
}

function hostScheduleSettings(settings) {
    const allowed = Object.fromEntries(Object.entries(settings).filter(([key]) => scheduleSettings.has(key)));
    if (allowed.finalsTime == null || allowed.finalsTime === '') delete allowed.finalsTime;
    for (const key of ['divisionDurations', 'divisionFinalTimes']) {
        if (allowed[key]) allowed[key] = Object.fromEntries(Object.entries(allowed[key]).filter(([, value]) => value != null && value !== ''));
    }
    return allowed;
}

// Use the browser session claim to key the workspace. Finish requests verify
// the current claims again before using a discovered server review.
export function tournamentSessionId(session) {
    const payload = session?.access_token?.split('.')[1];
    if (!payload) return null;
    try {
        const { session_id: id } = JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/')));
        return typeof id === 'string' && id ? id : null;
    } catch { return null; }
}

export function createTournamentClient(supabase, { userId, sessionId, scopeId = 'all', hostEvent, isCurrent = () => true } = {}) {
const usesFixedPairRehearsal = isFictionalRehearsalEventId(fixedPairRehearsalEvent)
    && supabase.supabaseUrl === `https://${stagingProject}.supabase.co`
    && String(hostEvent?.id) === fixedPairRehearsalEvent;
let rehearsalReady = false;
let rehearsalLoad = 0;
let rehearsalWriting = false;

async function verifyActor() {
    if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || auth?.user?.id !== userId) throw new Error('Your signed-in account changed. Reload Tournament Manager before saving.');
    if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
}

async function verifyFinishSession() {
    if (!sessionId) return;
    const { data, error } = await supabase.auth.getClaims();
    if (error || data?.claims?.sub !== userId || data.claims.session_id !== sessionId
        || data.claims.role !== 'authenticated' || !isCurrent()) throw new Error(CONTEXT_CHANGED);
}

async function verifyFinishActor() {
    await verifyActor();
    await verifyFinishSession();
}

function publishedBookingScope(data) {
    const organisationId = hostEvent?.organisationId ?? null;
    if (!userId || !data?.event?.id || data.event.is_visible !== true || !data.capabilities?.includes('schedule')
        || (hostEvent ? !organisationId || data.organisationId !== organisationId || scopeId !== `org:${organisationId}`
            || String(data.event.id) !== String(hostEvent.id) || data.hostSchedule !== true : scopeId !== 'all')) return null;
    return { p_event_id: data.event.id, p_organisation_id: organisationId };
}

async function discoverPublishedBookingChanges(data) {
    const scope = publishedBookingScope(data);
    if (!scope) return false;
    await verifyFinishActor();
    const { data: available, error } = await supabase.rpc('native_can_remove_reviewed_match_booking', scope);
    if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
    if (missingRpc(error)) return false;
    if (error) throw new Error(error.message);
    return available === true;
}

async function changePublishedBooking(data, reviewed, booking = null) {
    const scope = publishedBookingScope(data);
    const current = publishedBookingEvidence(data, reviewed.matchId);
    if (!scope || !current || JSON.stringify(current) !== JSON.stringify(reviewed) || Boolean(booking) === Boolean(current.booking)) {
        throw new Error('The booking changed. Refresh and review the current timetable.');
    }
    const payload = {
        ...scope, p_draw_id: current.drawId, p_expected_draw: current.drawVersion, p_match_id: current.matchId,
        p_expected_match: current.matchVersion, p_expected_schedule: current.scheduleRevision,
        ...(booking ? { p_booking: booking } : {}),
    };
    await verifyFinishActor();
    const { data: receipt, error } = await supabase.rpc(booking ? 'native_rebook_reviewed_match_booking' : 'native_remove_reviewed_match_booking', payload);
    if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
    if (error) throw new Error(missingRpc(error) ? 'Published booking changes are unavailable on this connection.' : error.message);
    if (receipt?.eventId !== current.eventId || receipt.drawId !== current.drawId || receipt.matchId !== current.matchId
        || receipt.status !== (booking ? 'rebooked' : 'removed') || receipt.scheduleRevision !== current.scheduleRevision + 1
        || receipt.publishedRevision !== receipt.scheduleRevision || !Number.isFinite(Date.parse(receipt.updatedAt))
        || receipt.updatedAt === current.matchVersion) {
        throw new Error('The saved booking response did not match this review.');
    }
    return receipt;
}

function finishScope(data, discover = false) {
    const organisationId = hostEvent?.organisationId ?? null;
    const canDiscover = discover && sessionId && data && !Object.hasOwn(data, 'tournamentFinish');
    if (!userId || (!data?.tournamentFinish && !canDiscover) || data?.event?.is_visible !== true || (hostEvent
        ? data.hostDrawPreparation !== true || String(data.event.id) !== String(hostEvent.id)
            || !organisationId || data.organisationId !== organisationId || scopeId !== `org:${organisationId}`
        : scopeId !== 'all' || !data.capabilities?.includes('corrections'))) {
        throw new Error('Open the public tournament in its authorised workspace.');
    }
    return { p_event: data.event.id, p_organisation: organisationId };
}

async function reviewedFinishRequest(data, method, { expected, discover = false } = {}) {
    const scope = finishScope(data, discover);
    await verifyFinishActor();
    const { data: receipt, error } = await supabase.rpc(method, expected == null ? scope : { ...scope, p_expected: expected });
    if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
    if (discover && missingRpc(error)) return null;
    if (error?.code === '55P03') throw new Error('Another operator is updating this tournament.');
    if (error) throw new Error(missingRpc(error) ? 'Finishing tournaments is unavailable on this connection.' : error.message);
    if (receipt?.eventId !== String(scope.p_event) || receipt.organisationId !== scope.p_organisation) {
        throw new Error('The tournament completion response did not match this event.');
    }
    if (discover) await verifyFinishSession();
    return receipt;
}

async function reviewTournamentFinish(data, discover = false) {
    const receipt = await reviewedFinishRequest(data, 'tm_review_tournament_finish', { discover });
    if (!receipt) return null;
    const divisionIds = new Set(data.divisions.map(division => division.id));
    const allowedStates = ['finished', 'before-end-date', 'no-divisions', 'needs-finalisation', 'ready'];
    if (!allowedStates.includes(receipt.state) || !Array.isArray(receipt.divisions)
        || new Set(receipt.divisions.map(division => division?.divisionId)).size !== receipt.divisions.length
        || receipt.divisions.some(division => !divisionIds.has(division?.divisionId) || typeof division.name !== 'string'
            || typeof division.finalised !== 'boolean')
        || !(receipt.endDate === null || isSapaRankingDate(receipt.endDate))
        || (receipt.state === 'finished' ? typeof receipt.finishedAt !== 'string' || !Number.isFinite(Date.parse(receipt.finishedAt)) : receipt.finishedAt !== null)
        || (receipt.state === 'ready' ? typeof receipt.reviewToken !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.reviewToken) || !receipt.divisions.length
            || receipt.divisions.some(division => !division.finalised) : receipt.reviewToken !== null)) {
        throw new Error('The tournament completion review could not be verified.');
    }
    return receipt;
}

async function finishTournament(data, review) {
    const scope = finishScope(data);
    if (review?.eventId !== String(scope.p_event) || review.organisationId !== scope.p_organisation || review.state !== 'ready'
        || !/^[a-f0-9]{64}$/.test(review.reviewToken)) throw new Error('Review the current tournament before finishing.');
    const receipt = await reviewedFinishRequest(data, 'tm_finish_reviewed_tournament', { expected: review.reviewToken });
    if (receipt.state !== 'finished' || receipt.reviewToken !== review.reviewToken || !Number.isFinite(Date.parse(receipt.finishedAt))) {
        throw new Error('The tournament completion receipt could not be verified.');
    }
    return receipt;
}

async function reviewFinalisation(data, divisionId) {
    const eventId = data.event.id;
    const hostScope = hostEvent ? finishScope(data) : null;
    if (!hostScope && (scopeId !== 'all' || !userId)) throw new Error(FINALISATION_CHANGED);
    const evidence = divisionResultEvidence(data, divisionId, Boolean(hostScope));
    if (hostScope) await verifyFinishActor();
    else await verifyActor();
    const { data: receipt, error } = await supabase.rpc(hostScope ? 'tm_host_division_finalisation' : 'tm_review_division_finalisation',
        { p_event: eventId, p_division: divisionId, ...hostScope });
    if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
    if (error && (hostScope || error.code !== 'PGRST202')) throw new Error(error.message);
    if (!error && (!finalisationReceiptMatches(receipt, eventId, divisionId)
        || (hostScope && receipt.organisationId !== hostScope.p_organisation))) throw new Error(FINALISATION_CHANGED);
    const fresh = await tournamentRpc('snapshot', { p_event: String(eventId) });
    if (!isCurrent() || String(fresh?.event?.id) !== String(eventId)
        || divisionResultEvidence(fresh, divisionId, Boolean(hostScope)) !== evidence) {
        throw new Error(FINALISATION_CHANGED);
    }
    return { eventId: String(eventId), divisionId, evidence, fingerprint: error ? null : receipt.fingerprint };
}

async function finaliseDivision(data, divisionId, review) {
    const eventId = data.event.id;
    const hostScope = hostEvent ? finishScope(data) : null;
    if ((!hostScope && (scopeId !== 'all' || !userId)) || review?.eventId !== String(eventId) || review.divisionId !== divisionId
        || divisionResultEvidence(data, divisionId, Boolean(hostScope)) !== review.evidence) throw new Error(FINALISATION_CHANGED);
    const request = { p_event: eventId, p_division: divisionId };
    if (hostScope) {
        if (!review.fingerprint) throw new Error(FINALISATION_CHANGED);
        await verifyFinishActor();
        const { data: receipt, error } = await supabase.rpc('tm_host_division_finalisation',
            { ...request, ...hostScope, p_expected: review.fingerprint });
        if (error) throw new Error(error.message);
        if (!isCurrent() || !finalisationReceiptMatches(receipt, eventId, divisionId)
            || receipt.organisationId !== hostScope.p_organisation || receipt.fingerprint !== review.fingerprint) {
            throw new Error('Could not verify the division finalisation.');
        }
        return receipt;
    }
    if (review.fingerprint === null) {
        // Older backends only support the legacy write. Recheck the exact visible scores first.
        const fresh = await tournamentRpc('snapshot', { p_event: String(eventId) });
        if (String(fresh?.event?.id) !== review.eventId || divisionResultEvidence(fresh, divisionId) !== review.evidence) {
            throw new Error(FINALISATION_CHANGED);
        }
        return tournamentRpc('finalise', request);
    }
    const receipt = await tournamentRpc('finalise_reviewed_division', { ...request, p_expected: review.fingerprint });
    if (!isCurrent() || !finalisationReceiptMatches(receipt, eventId, divisionId) || receipt.fingerprint !== review.fingerprint) {
        throw new Error('Could not verify the division finalisation.');
    }
    return receipt;
}

async function nativeSeeding(snapshot, divisionId, source, expected, confirmation = null) {
    const eventId = snapshot.event.id;
    const organisationId = hostEvent?.organisationId ?? null;
    const allowedScope = hostEvent
        ? scopeId === `org:${organisationId}` && String(eventId) === String(hostEvent.id)
            && snapshot.hostDrawPreparation === true && snapshot.organisationId === organisationId
        : scopeId === 'all';
    if (!userId || !allowedScope || !snapshot.capabilities.includes('seeds')
        || !snapshot.divisions.some(division => division.id === divisionId && division.is_active !== false)) {
        throw new Error('Open this division in its authorised tournament workspace.');
    }
    const current = snapshot.confirmations.find(row => row.division_id === divisionId);
    const category = nativeSapaSeedCategory(source);
    if (!category || !current?.players_confirmed_at || current.players_valid === false || current.revision !== expected) {
        throw new Error('Confirm the current player list before reviewing 4M seeding.');
    }
    const eligible = new Set(snapshot.registrations.filter(row => row.division_id === divisionId
        && row.status !== 'withdrawn' && !current.review?.excluded?.includes(row.id)).map(row => row.id));
    if (confirmation && (typeof confirmation.reviewToken !== 'string' || !confirmation.reviewToken
        || !Array.isArray(confirmation.seeds) || !confirmation.seeds.length || new Set(confirmation.seeds).size !== confirmation.seeds.length
        || confirmation.seeds.some(id => !eligible.has(id)))) {
        throw new Error('Review the 4M seed order again before confirming.');
    }

    if (hostEvent) await verifyActor();
    else await verifyFinishActor();

    const payload = { p_event: eventId, p_division: divisionId, p_expected: expected, p_organisation: organisationId };
    const { data, error } = await (confirmation ? supabase.rpc('tm_confirm_native_sapa_seeding', {
        ...payload, p_configuration: confirmation.configuration, p_seeds: confirmation.seeds, p_review_token: confirmation.reviewToken,
    }) : supabase.rpc('tm_review_native_sapa_seeding', { ...payload, p_source: source }));
    if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
    if (error) throw new Error(missingRpc(error) ? '4M ranking seeding is unavailable on this connection.' : error.message, { cause: error });
    if (!confirmation && !reviewedSapaSeeds(data, category, eligible)) {
        throw new Error('The 4M rankings did not match the reviewed division. Reload the tournament and try again.');
    }
    return data;
}

async function openingPairing(snapshot, draw, action, payload = {}) {
    const eventId = snapshot.event.id;
    const organisationId = hostEvent?.organisationId ?? null;
    const allowedScope = hostEvent
        ? scopeId === `org:${organisationId}` && String(eventId) === String(hostEvent.id)
        : scopeId === 'all';
    if (!userId || !allowedScope || String(draw.event_id) !== String(eventId) || !snapshot.capabilities.includes('draws')) {
        throw new Error('Open this draw in its authorised tournament workspace.');
    }
    if (draw.status !== 'draft' || draw.draw_kind !== 'main' || draw.format !== 'knockout' || draw.published_at) {
        throw new Error('Opening positions can be edited in a private knockout draw before publication.');
    }

    const expectedSlots = new Map(snapshot.matches.filter(match => match.draw_id === draw.id && match.stage === 'knockout' && match.round_number === 1)
        .flatMap(match => [[`${match.id}:1`, match.entry_one_id ?? null], [`${match.id}:2`, match.entry_two_id ?? null]]));
    if (action === 'swap') {
        const first = openingSlotKey(payload.first);
        const second = openingSlotKey(payload.second);
        if (first === second || !payload.p_draw_token || !expectedSlots.has(first) || !expectedSlots.has(second)
            || expectedSlots.get(first) !== payload.first.entryId || expectedSlots.get(second) !== payload.second.entryId) {
            throw new Error('Review the current opening positions again.');
        }
        expectedSlots.set(first, payload.second.entryId);
        expectedSlots.set(second, payload.first.entryId);
    }

    await verifyActor();
    const { data: receipt, error } = await supabase.rpc('tm_opening_pairing', {
        p_event: eventId, p_draw: draw.id, p_action: action, p_payload: payload, p_organisation: organisationId,
    });
    if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
    if (error) throw new Error(missingRpc(error) ? 'Saved draw editing is unavailable on this connection.' : error.message);

    const slots = receipt?.slots;
    const matchesSlots = Array.isArray(slots) && slots.length === expectedSlots.size && slots.length > 0
        && slots.every(slot => slot && typeof slot.matchId === 'string' && (slot.side === 1 || slot.side === 2)
            && expectedSlots.has(openingSlotKey(slot)) && expectedSlots.get(openingSlotKey(slot)) === slot.entryId)
        && new Set(slots.map(openingSlotKey)).size === slots.length;
    if (!matchesSlots || String(receipt.eventId) !== String(eventId) || receipt.organisationId !== organisationId
        || receipt.divisionId !== draw.division_id || receipt.drawId !== draw.id || receipt.action !== action
        || typeof receipt.drawToken !== 'string' || !receipt.drawToken || typeof receipt.updatedAt !== 'string') {
        throw new Error('The opening positions changed. Refresh the tournament and review the saved draw.');
    }
    if (action === 'review' ? receipt.updatedAt !== draw.updated_at
        : receipt.drawToken === payload.p_draw_token || typeof receipt.scheduleNeedsReview !== 'boolean') {
        throw new Error('The saved draw version could not be confirmed. Refresh the tournament.');
    }
    return receipt;
}

async function hostDrawOperation(snapshot, draw, operation) {
    const { event, matches } = snapshot;
    if (!hostEvent || !userId || scopeId !== `org:${hostEvent.organisationId}`
        || String(event.id) !== String(hostEvent.id) || String(draw.event_id) !== String(event.id)
        || event.is_visible !== true || snapshot.hostDrawPreparation !== true || snapshot.organisationId !== hostEvent.organisationId
        || !snapshot.divisions.some(division => division.id === draw.division_id && division.is_active !== false)
        || !snapshot.draws.some(current => current.id === draw.id && current.updated_at === draw.updated_at && current.status === draw.status)) {
        throw new Error('Open this published draw in its authorised organisation workspace.');
    }
    if (operation.match && (!canScoreNativeMatch(draw, operation.match) || !matches.some(match =>
        match.id === operation.match.id && match.draw_id === draw.id && match.updated_at === operation.match.updated_at
        && match.status === operation.match.status && match.is_featured === operation.match.is_featured))) {
        throw new Error('The reviewed match changed. Refresh the tournament and review it again.');
    }
    await verifyActor();
    const context = { client: supabase, event, draw, operation, scopeId, isCurrent };
    try {
        switch (operation.type) {
            case 'match-result': return await saveNativeMatchResult(context);
            case 'enable-silver':
            case 'plate': return await saveReviewedPlate(context);
            default: return await saveOrganisationDrawOperation(context);
        }
    } catch (error) {
        if (missingRpc(error)) throw new Error('Organiser results editing is unavailable on this connection.');
        throw error;
    }
}

function saveHostPlate(snapshot, draw, review) {
    const drawMatches = snapshot.matches.filter(match => match.draw_id === draw.id);
    const eventDraws = snapshot.draws.filter(item => String(item.event_id) === String(snapshot.event.id));
    if (review.type === 'enable-silver') {
        if (!canEnableSilverPlate(draw, drawMatches, eventDraws)) throw new Error('Review the current Silver plate setting again.');
        return hostDrawOperation(snapshot, draw, { type: 'enable-silver' });
    }
    const current = prepareLinkedPlate(draw, drawMatches, snapshot.entries.filter(entry => entry.draw_id === draw.id));
    if (review.type !== 'plate' || !current?.versions || JSON.stringify(current) !== JSON.stringify(review.plate)
        || eventDraws.some(item => item.division_id === draw.division_id && item.draw_kind === current.kind)) {
        throw new Error('The linked plate or opening results changed. Refresh and review the draw again.');
    }
    return hostDrawOperation(snapshot, draw, { type: 'plate', plate: current });
}

function matchesRehearsalSnapshot(data, { p_organisation, p_event }) {
    return data?.organisationId === p_organisation && String(data.event?.id) === String(p_event)
        && data.hostDrawPreparation === true && Array.isArray(data.capabilities) && data.capabilities.includes('draws');
}

async function fixedPairRehearsalRequest(operation, payload) {
    if (!sessionId || typeof supabase.auth.getClaims !== 'function') throw new Error(CONTEXT_CHANGED);
    await verifyFinishSession();
    if (rehearsalWriting) throw new Error('Wait for the staging tournament save to finish.');
    if (payload.p_action !== 'snapshot') {
        if (!rehearsalReady) throw new Error('Load the authorised staging tournament before saving.');
        rehearsalReady = false;
        rehearsalWriting = true;
        try {
            return await supabase.rpc(fixedPairRehearsalRpc[operation], payload);
        } finally {
            rehearsalWriting = false;
        }
    }

    // The enrolled event must use both staging gateways. A different event
    // keeps the normal loader with its existing compatibility fallback.
    const load = ++rehearsalLoad;
    rehearsalReady = false;
    const schedule = await supabase.rpc(fixedPairRehearsalRpc.tm_host_schedule, payload);
    if (schedule.error || schedule.data?.error) return schedule;
    if (!matchesRehearsalSnapshot(schedule.data, payload) || schedule.data.hostSchedule !== true
        || !schedule.data.capabilities.includes('schedule') || !/^[a-f0-9]{32}$/.test(schedule.data.sourceFingerprint)) {
        throw new Error('The staging timetable did not match the reviewed event and organisation.');
    }

    await verifyFinishSession();
    if (load !== rehearsalLoad) throw new Error(CONTEXT_CHANGED);
    const draws = await supabase.rpc(fixedPairRehearsalRpc.tm_host_draw_preparation, payload);
    if (draws.error || draws.data?.error || !matchesRehearsalSnapshot(draws.data, payload)) {
        throw new Error('Could not verify the staging draw preparation route for this event.');
    }
    await verifyFinishSession();
    if (load !== rehearsalLoad) throw new Error(CONTEXT_CHANGED);
    rehearsalReady = true;
    return schedule;
}

async function tournamentRpc(name, args = {}) {
    let operation = `tm_${name}`;
    let payload = args;
    if (hostEvent) {
        if (!userId || !HOST_ACTIONS.has(name) || scopeId !== `org:${hostEvent.organisationId}`
            || String(args.p_event) !== String(hostEvent.id)) {
            throw new Error('Open the requested draw in its authorised organisation workspace.');
        }
        await verifyActor();
        const { p_event, rotation, ...fields } = args;
        const preparingRotation = rotation || (name === 'confirm' && args.p_kind === 'format' && isRotation(args.p_payload?.format))
            || (name === 'save_draw' && isRotation(args.p_draw?.format));
        if (name === 'qualify') operation = 'tm_host_group_qualification';
        else if (HOST_ROTATION_RESULTS.includes(name)) operation = 'tm_host_rotation_result';
        else if (HOST_ROTATION_SCHEDULE.includes(name)) operation = 'tm_host_rotation_schedule';
        else if (HOST_EVENT_SCHEDULE.includes(name)) operation = 'tm_host_schedule';
        else operation = preparingRotation ? 'tm_host_rotation_preparation' : 'tm_host_draw_preparation';
        payload = { p_organisation: hostEvent.organisationId, p_event, p_action: name, p_payload: fields };
    } else if (!['list_events', 'snapshot'].includes(name)) {
        if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
        if (!userId || scopeId !== 'all') throw new Error('Open Tournament Manager in the all-workspaces scope with your signed-in account before saving.');
        await verifyActor();
    }
    const fixedPairRequest = usesFixedPairRehearsal && Object.hasOwn(fixedPairRehearsalRpc, operation);
    let { data, error } = await (fixedPairRequest
        ? fixedPairRehearsalRequest(operation, payload) : supabase.rpc(operation, payload));
    if (!fixedPairRequest && hostEvent && name === 'snapshot' && missingRpc(error)) {
        await verifyActor();
        ({ data, error } = await supabase.rpc('tm_host_draw_preparation', payload));
    }
    if (error) {
        if (missingRpc(error) || error.code === '42P01') throw new Error('Tournament Manager is unavailable on this connection. Ask an administrator to check the installed tm_* backend.');
        throw new Error(error.message);
    }
    if (data?.error) throw new Error(typeof data.error === 'string' ? data.error : data.error.message || 'Tournament request failed.');
    if (hostEvent) {
        if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
        const receivedEvent = name === 'snapshot' ? data?.event?.id : data?.eventId;
        const matchesAction = name === 'snapshot' ? data?.hostDrawPreparation === true : data?.action === name;
        const scheduleStatus = { save_availability: 'saved', save_schedule: 'draft', publish_schedule: 'published' }[name];
        if (data?.organisationId !== hostEvent.organisationId || String(receivedEvent) !== String(hostEvent.id) || !matchesAction
            || (args.p_division && args.p_division !== data?.divisionId)
            || (['publish_draw', 'qualify', ...HOST_ROTATION_RESULTS, ...HOST_ROTATION_SCHEDULE].includes(name) && args.p_draw !== data?.drawId)
            || (HOST_ROTATION_SCHEDULE.includes(name) && (!Array.isArray(data?.bookings) || typeof data?.review !== 'string'))
            || (name === 'record_rotation_score' && (args.p_match !== data?.matchId || data?.status !== 'in_progress'))
            || (name === 'complete_rotation' && data?.status !== 'completed')
            || (scheduleStatus && (data?.status !== scheduleStatus || data?.revision !== args.p_expected + (name === 'publish_schedule' ? 0 : 1)))
            || (name === 'save_draw' && !data?.drawId)) {
            throw new Error('The host tournament response did not match the reviewed event and action.');
        }
    }
    return name === 'snapshot' ? bindTournamentEventLicences(data, args.p_event) : data;
}
function rotationSchedule(name, data, draw, minutes, rest, review) {
    return tournamentRpc(name, {
        p_event: data.event.id, p_draw: draw.id, p_expected: draw.updated_at, p_minutes: minutes, p_rest: rest,
        p_match_versions: Object.fromEntries(data.matches.filter(m => m.draw_id === draw.id).map(m => [m.id, m.updated_at])),
        ...(review ? { p_review: review } : {}),
    });
}

async function reviewedFixedPairScore(data, draw, match, score, liveOnly) {
    const recorded = hasNativeMatchResult(match);
    const completedCorrection = !liveOnly && recorded && data.canCorrectCompletedResults === true
        && draw.status === 'completed' && ['played', 'retirement'].includes(match.result_type)
        && score?.kind === match.result_type && score.winner === match.winner_entry_id;
    const expectedStatus = liveOnly ? 'in_progress' : reviewedResultStatuses.get(score?.kind);
    const validOutcome = liveOnly
        ? score?.kind === 'live' && score.winner === null && match.status === 'in_progress' && data.event.is_visible === true
        : expectedStatus && [match.entry_one_id, match.entry_two_id].includes(score.winner);
    if (!validOutcome || !data.capabilities.includes(recorded ? 'corrections' : 'results')
        || String(draw.event_id) !== String(data.event.id) || (!canUpdateNativeMatches(draw) && !completedCorrection)
        || !canScoreNativeMatch(draw, match)
        || !data.draws.some(current => current.id === draw.id && current.updated_at === draw.updated_at && current.status === draw.status)
        || !data.matches.some(current => current.id === match.id && current.draw_id === draw.id
            && current.updated_at === match.updated_at && current.status === match.status
            && current.entry_one_id === match.entry_one_id && current.entry_two_id === match.entry_two_id)) {
        throw new Error(liveOnly ? 'Open the current live match in its authorised tournament workspace.'
            : 'Open the reviewed match in its authorised tournament workspace.');
    }
    const receipt = await tournamentRpc(liveOnly ? 'record_live_score' : 'record_reviewed_result', {
        p_event: data.event.id, p_draw: draw.id, p_match: match.id,
        p_expected_draw: draw.updated_at, p_expected_match: match.updated_at, p_result: score,
    });
    if (!isCurrent() || receipt?.eventId !== String(data.event.id) || receipt.drawId !== draw.id || receipt.matchId !== match.id
        || receipt.status !== expectedStatus || !Number.isFinite(Date.parse(receipt.updatedAt)) || receipt.updatedAt === match.updated_at
        || !liveOnly && receipt.winnerEntryId !== score.winner) {
        throw new Error(liveOnly ? 'Could not verify the saved live score.' : 'Could not verify the saved result.');
    }
    return receipt;
}

function groupTieScope(data, draw) {
    const organisationId = hostEvent?.organisationId ?? null;
    if (!userId || !data?.event?.id || !data.draws.some(row => row.id === draw.id)
        || String(draw.event_id) !== String(data.event.id)) return null;
    if (hostEvent) {
        if (!organisationId || data.organisationId !== organisationId || scopeId !== `org:${organisationId}`
            || String(hostEvent.id) !== String(data.event.id) || data.hostDrawPreparation !== true) return null;
    } else if (scopeId !== 'all' || !data.capabilities.includes('corrections')) return null;
    return { p_event: data.event.id, p_draw: draw.id, p_organisation: organisationId };
}

function unstartedDrawReopeningScope(data, draw) {
    return sessionId && isCurrent() && canRecoverPublishedDraw(data, draw, !hostEvent) ? groupTieScope(data, draw) : null;
}

async function requestUnstartedDrawReopening(data, draw, confirmation = null) {
    const scope = unstartedDrawReopeningScope(data, draw);
    if (!scope) throw new Error('Open an unstarted published draw with tournament owner or corrections access.');
    const review = confirmation?.review;
    const reason = typeof confirmation?.reason === 'string' ? confirmation.reason.trim() : '';
    if (confirmation && (!drawReopeningMatches(review, scope) || !validDrawReopeningToken(review.reviewToken)
        || !reason || reason.length > 500)) {
        throw new Error('Review this draw and its bookings, then enter a reason for reopening.');
    }

    await verifyFinishActor();
    const { data: receipt, error } = await supabase.rpc(
        confirmation ? 'tm_reopen_unstarted_draw' : 'tm_review_unstarted_draw_reopening',
        confirmation ? { ...scope, p_token: review.reviewToken, p_reason: reason } : scope,
    );
    if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
    if (error) throw new Error(missingRpc(error) ? drawReopeningUnavailable : error.message);
    if (!drawReopeningMatches(receipt, scope) || (confirmation
        ? receipt.reopened !== true || reopeningCountKeys.some(key => receipt[key] !== review[key])
        : !validDrawReopeningToken(receipt.reviewToken))) {
        throw new Error('The reopening response did not match this draw and its reviewed bookings.');
    }
    return receipt;
}

return {
    drawPublication: !usesFixedPairRehearsal && sessionId
        ? createPublicationRequest(supabase, { userId, scopeId, hostEvent, isCurrent }) : undefined,
    canReviewUnstartedDrawReopening: (data, draw) => unstartedDrawReopeningScope(data, draw) !== null,
    reviewUnstartedDrawReopening: (data, draw) => requestUnstartedDrawReopening(data, draw),
    reopenUnstartedDraw: (data, draw, review, reason) => requestUnstartedDrawReopening(data, draw, { review, reason }),
    canReviewGroupReopening: (data, draw) => groupTieScope(data, draw) !== null,
    reviewGroupReopening: async (data, draw) => {
        const scope = groupTieScope(data, draw);
        if (!scope) throw new Error('Tournament owner or corrections access is required.');
        await verifyFinishActor();
        const { data: review, error } = await supabase.rpc('tm_review_group_reopening', scope);
        if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
        if (error) throw new Error(missingRpc(error) ? 'Group qualification reopening is unavailable on this connection.' : error.message);
        if (review?.eventId !== String(scope.p_event) || review.drawId !== scope.p_draw
            || !Number.isSafeInteger(review.matchCount) || review.matchCount < 1
            || !Number.isSafeInteger(review.publishedBookingCount) || review.publishedBookingCount < 0
            || review.publishedBookingCount > review.matchCount
            || typeof review.reviewToken !== 'string' || !review.reviewToken.trim()) {
            throw new Error('The elimination match review did not match this draw.');
        }
        return review;
    },
    reopenGroupQualification: async (data, draw, review, reason) => {
        const scope = groupTieScope(data, draw);
        const note = typeof reason === 'string' ? reason.trim() : '';
        if (!scope || review?.eventId !== String(scope.p_event) || review.drawId !== scope.p_draw
            || typeof review.reviewToken !== 'string' || !review.reviewToken.trim() || !note || note.length > 500) {
            throw new Error('Review the current elimination matches and enter a reason before reopening.');
        }
        await verifyFinishActor();
        const { data: receipt, error } = await supabase.rpc('tm_reopen_group_qualification', {
            ...scope, p_token: review.reviewToken, p_reason: note,
        });
        if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
        if (error) throw new Error(error.message);
        if (receipt?.eventId !== review.eventId || receipt.drawId !== review.drawId
            || receipt.reopened !== true || receipt.matchCount !== review.matchCount) {
            throw new Error('The reopening response did not match the reviewed elimination matches.');
        }
        return receipt;
    },
    reviewGroupTies: async (data, draw) => {
        const scope = groupTieScope(data, draw);
        if (!scope) throw new Error('Tournament owner or corrections access is required.');
        await verifyFinishActor();
        const { data: review, error } = await supabase.rpc('tm_review_group_ties', scope);
        if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
        if (error) throw new Error(missingRpc(error) ? 'Group tie review is unavailable on this connection.' : error.message);
        if (!Array.isArray(review?.groups)) throw new Error('Could not check the current group ties.');
        return review.groups;
    },
    resolveGroupTie: async (data, draw, choice, reason) => {
        const scope = groupTieScope(data, draw);
        if (!scope) throw new Error('Tournament owner or corrections access is required.');
        await verifyFinishActor();
        const { data: receipt, error } = await supabase.rpc('tm_resolve_group_tie', {
            ...scope, p_group: choice.groupId, p_token: choice.token, p_order: choice.order, p_reason: reason,
        });
        if (!isCurrent()) throw new Error(CONTEXT_CHANGED);
        if (error) throw new Error(error.message);
        if (receipt?.groupId !== choice.groupId || JSON.stringify(receipt.entryIds) !== JSON.stringify(choice.order)) {
            throw new Error('Could not verify the saved group order.');
        }
    },
    ...(hostEvent && { scoringStaff: createHostScoringAccess(supabase, { hostEvent, scopeId, verifyActor, isCurrent }) }),
    ...(sessionId && { discoverTournamentFinish: async data => {
        const review = await reviewTournamentFinish(data, true);
        return review ? { finishedAt: review.finishedAt } : null;
    } }),
    ...(!hostEvent && scopeId === 'all' && { listRankingHandoffs: async (cursor, signal) => {
        await verifyFinishActor();
        if (signal?.aborted) throw new Error(CONTEXT_CHANGED);
        const page = await readRankingHandoffPage(supabase, cursor, signal);
        if (!isCurrent() || signal?.aborted) throw new Error(CONTEXT_CHANGED);
        return page;
    } }),
    readRankingHandoff: async (data, signal) => {
        const scope = finishScope(data);
        await verifyFinishActor();
        if (signal?.aborted) throw new Error(CONTEXT_CHANGED);
        const rows = await readEventRankingHandoff(supabase, scope, data, signal);
        if (!isCurrent() || signal?.aborted) throw new Error(CONTEXT_CHANGED);
        return rows;
    },
    readPublishedPoints: async (data, signal) => {
        const { p_event } = finishScope(data);
        await verifyFinishActor();
        if (signal?.aborted) throw new Error(CONTEXT_CHANGED);
        const divisions = await readPublishedEventPoints(supabase, p_event, signal);
        if (!isCurrent() || signal?.aborted) throw new Error(CONTEXT_CHANGED);
        return divisions;
    },
    saveRegistration: (data, division, registration, payload) => tournamentRpc('save_registration', { p_event: data.event.id, p_division: division, p_registration: registration?.id || null, p_payload: payload, p_expected: registration?._revision || null }),
    saveDivision: (data, division, name, active) => tournamentRpc('save_division', { p_event: data.event.id, p_division: division, p_name: name, p_active: active }),
    qualify: async (data, draw, matches, rankedQualifiers, rankedOverride, groupBookingToken) => {
        const payload = { p_event: data.event.id, p_draw: draw.id, p_expected: draw.updated_at, p_matches: matches };
        const currentToken = data.groupPlacementReservations?.[draw.id]?.token || undefined;
        if ((groupBookingToken || undefined) !== currentToken) throw new Error('The reserved court times changed. Refresh the draw and review them again.');
        const reviewed = !hostEvent && (needsReviewedGroupQualification(draw) || Boolean(groupBookingToken));
        if ((hostEvent || reviewed) && (!canOpenGroupQualification(data, draw, Boolean(hostEvent))
            || !data.draws.some(candidate => candidate.id === draw.id && candidate.division_id === draw.division_id
                && String(candidate.event_id) === String(data.event.id) && candidate.updated_at === draw.updated_at)
            || (hostEvent && (data.hostDrawPreparation !== true || data.organisationId !== hostEvent.organisationId)))) {
            throw new Error('Open this draw in its authorised tournament workspace.');
        }
        if (hostEvent || reviewed) {
            const groupMatches = new Map(data.matches.filter(m => m.draw_id === draw.id && m.stage === 'group').map(m => [m.id, m.updated_at]));
            payload.p_group_versions = Object.fromEntries(groupMatches);
            if (groupBookingToken) payload.p_group_booking_token = groupBookingToken;
            payload.p_group_sets = Object.fromEntries(data.sets.filter(set => groupMatches.has(set.match_id))
                .map(set => [set.match_id + ':' + set.set_number, [set.entry_one_games, set.entry_two_games, set.is_match_tiebreak]]));
            payload.p_group_results = Object.fromEntries(data.matches.filter(m => groupMatches.has(m.id)).map(m => [m.id,
                [m.group_id, m.entry_one_id, m.entry_two_id, m.winner_entry_id, m.status, m.result_summary ?? null]]));
            if (rankedQualifiers) {
                payload.p_ranked_qualifiers = rankedQualifiers;
                if (rankedOverride) payload.p_ranked_override = rankedOverride;
            }
        }
        if (reviewed) {
            const { p_event, ...p_payload } = payload;
            const receipt = await tournamentRpc('qualify_reviewed', { p_event, p_payload });
            if (!isCurrent() || receipt?.organisationId !== null || String(receipt?.eventId) !== String(p_event)
                || receipt?.drawId !== draw.id || receipt?.divisionId !== draw.division_id || receipt?.action !== 'qualify') {
                throw new Error('The tournament response did not match the reviewed qualifiers.');
            }
            return receipt;
        }
        const receipt = await tournamentRpc('qualify', payload);
        if (hostEvent && receipt?.divisionId !== draw.division_id) {
            throw new Error('The host tournament response did not match the reviewed division.');
        }
        return receipt;
    },
    list: () => tournamentRpc('list_events'),
    load: eventId => tournamentRpc('snapshot', { p_event: eventId }),
    saveSettings: (data, settings, days) => tournamentRpc(hostEvent ? 'save_availability' : 'save_settings', {
        p_event: data.event.id, p_expected: data.settingsRevision, p_days: days,
        p_settings: hostEvent ? hostScheduleSettings(settings) : settings,
        ...(hostEvent ? { p_source: data.sourceFingerprint } : {}),
    }),
    confirm: (data, division, kind, payload) => tournamentRpc('confirm', { p_event: data.event.id, p_division: division, p_kind: kind, p_payload: payload, p_expected: data.confirmations.find(c => c.division_id === division)?.revision || 0 }),
    reviewNativeSeeding: (data, division, source, expected) => nativeSeeding(data, division, source, expected),
    confirmNativeSeeding: (data, division, configuration, seeds, expected, reviewToken) => nativeSeeding(
        data, division, configuration.ranking_source, expected, { configuration, seeds, reviewToken }),
    ...(hostEvent ? {
        saveHostScore: (data, draw, match, score) => hostDrawOperation(data, draw, { type: 'match-result', match, score }),
        startHostMatch: (data, draw, match) => {
            if (!['scheduled', 'pending'].includes(match.status)) throw new Error('Choose a match that is ready to start.');
            return hostDrawOperation(data, draw, { type: 'live', match, expectedStatus: 'in_progress' });
        },
        clearHostMatchLive: (data, draw, match) => {
            if (!canUpdateNativeMatches(draw) || match.status !== 'in_progress') {
                throw new Error('Choose a match that is currently live.');
            }
            return hostDrawOperation(data, draw, {
                type: 'live', match, expectedStatus: match.scheduled_start ? 'scheduled' : 'pending',
            });
        },
        toggleHostMatchFeatured: (data, draw, match) => {
            if (!canUpdateNativeMatches(draw) || typeof match.is_featured !== 'boolean') {
                throw new Error('Review a match with available feature controls.');
            }
            return hostDrawOperation(data, draw, { type: 'feature', match, expectedFeatured: !match.is_featured });
        },
        saveHostPlate,
        completeHostDraw: (data, draw) => {
            const matches = data.matches.filter(match => match.draw_id === draw.id);
            if (!canScoreNativeDraw(draw) || !canCompleteNativeDraw(draw, matches)) {
                throw new Error('Resolve every match and review the draw before completing it.');
            }
            return hostDrawOperation(data, draw, { type: 'complete', matches: nativeCompletionReview(matches) });
        },
        readDraftRotationSchedule: (data, draw) => rotationSchedule('read_draft_rotation_schedule', data, draw),
        discardDraftRotationSchedule: (data, draw) => rotationSchedule('discard_draft_rotation_schedule', data, draw),
        previewRotationSchedule: (data, draw, minutes, rest) => rotationSchedule('preview_rotation_schedule', data, draw, minutes, rest),
        applyRotationSchedule: (data, draw, minutes, rest, review) => rotationSchedule('apply_rotation_schedule', data, draw, minutes, rest, review),
        recordRotationScore: (data, draw, match, score, reason) => tournamentRpc('record_rotation_score', {
            p_event: data.event.id, p_draw: draw.id, p_expected: draw.updated_at,
            p_match: match.id, p_expected_match: match.updated_at, p_score: score, p_reason: reason || null,
        }),
        completeRotation: (data, draw) => tournamentRpc('complete_rotation', {
            p_event: data.event.id, p_draw: draw.id, p_expected: draw.updated_at,
            p_match_versions: Object.fromEntries(data.matches.filter(m => m.draw_id === draw.id).map(m => [m.id, m.updated_at])),
        }),
        confirmFormatAndSeeds: (data, division, configuration, seeds) => tournamentRpc('confirm', {
            p_event: data.event.id, p_division: division, p_kind: 'format_and_seeds',
            p_payload: { configuration, seeds }, p_expected: data.confirmations.find(c => c.division_id === division)?.revision || 0,
        }),
    } : {}),
    saveDraw: (data, division, draw) => tournamentRpc('save_draw', {
        p_event: data.event.id, p_division: division, p_expected: data.confirmations.find(c => c.division_id === division)?.revision || 0, p_draw: draw,
        ...(hostEvent ? { p_draw_token: data.draws.find(row => row.division_id === division && row.draw_kind === 'main')?._review_token || null } : {}),
    }),
    publishDraw: (data, draw) => tournamentRpc('publish_draw', {
        p_event: data.event.id, p_draw: draw.id, p_expected: draw.updated_at,
        ...(hostEvent ? { p_draw_token: draw._review_token, rotation: isRotation(draw.format) } : {}),
    }),
    reviewOpeningPairing: (data, draw) => openingPairing(data, draw, 'review'),
    swapOpeningPairing: (data, draw, review, first, second) => openingPairing(data, draw, 'swap', {
        p_draw_token: review.drawToken, first, second,
    }),
    saveSchedule: (data, plan) => tournamentRpc('save_schedule', {
        p_event: data.event.id, p_expected: data.schedule?.revision || 0, p_source: data.sourceFingerprint,
        p_assignments: plan.assignments, p_fixtures: plan.fixtures,
        p_settings: {
            ...(hostEvent ? hostScheduleSettings(plan.settings) : plan.settings),
            ...(Object.keys(plan.extensions || {}).length && { courtExtensions: plan.extensions }),
        },
    }),
    discoverPublishedBookingChanges,
    changePublishedBooking,
    publishSchedule: data => tournamentRpc('publish_schedule', {
        p_event: data.event.id, p_expected: data.schedule.revision,
        ...(hostEvent ? { p_source: data.sourceFingerprint } : {}),
    }),
    result: (data, match, result) => tournamentRpc('record_result', { p_event: data.event.id, p_match: match.id, p_expected: match.updated_at, p_result: result }),
    liveScore: (data, draw, match, score) => reviewedFixedPairScore(data, draw, match, score, true),
    reviewedScore: (data, draw, match, score) => reviewedFixedPairScore(data, draw, match, score, false),
    reviewFinalisation,
    finalise: finaliseDivision,
    reviewTournamentFinish: data => reviewTournamentFinish(data),
    finishTournament,
    access: (data, email, capabilities) => tournamentRpc('set_access', { p_event: data.event.id, p_email: email, p_capabilities: capabilities }),
};

}
