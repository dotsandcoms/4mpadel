import { sapaRuleApplies } from '../../../utils/sapaSchedule.js';
import { dayKey, localToday } from '../calendarData.js';
import { verifyPlayerAccountAccess } from '../playerProfileAccess.js';
import { readAll } from '../playersData.js';

const eventFields = 'id,event_name,venue,start_date,end_date,sapa_status,is_manual,is_visible,registration_access,sanction_status,event_status,cancelled_at,is_league,is_weekly,is_quick_event,rankedin_id,rankedin_url';
const divisionFields = 'id,event_id,name,format,is_active,cancelled_at,ranking_tier_id,ranking_category';
const officialTiers = new Set(['bronze', 'silver', 'gold', 'super gold', 's gold', 'major']);
const excludedEventStatuses = new Set([
    'draft', 'pending', 'private', 'cancelled', 'canceled', 'withdrawn', 'archived', 'complete', 'completed', 'finished',
]);
const pointsDrawFormats = new Set(['knockout', 'group knockout']);
const excludedDivisionFormats = new Set([
    'group', 'groups', 'group only', 'group stage', 'round robin', 'americano', 'team americano', 'mexicano', 'team mexicano',
]);
const trimmed = value => String(value ?? '').trim();
const normalized = value => trimmed(value).toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
const hasRankingTags = division => Boolean(division.ranking_tier_id) || division.ranking_category != null;
const linkedToRankedIn = event => Boolean(trimmed(event.rankedin_id) || trimmed(event.rankedin_url));
const drawKey = (eventId, divisionId) => `${eventId}:${divisionId}`;
const rulesKey = (tierId, category) => `${tierId}:${category}`;

function isEligibleEvent(event, today) {
    const start = dayKey(event.start_date);
    const end = event.end_date == null ? start : dayKey(event.end_date);
    return event.is_manual === true && event.is_visible === true && !event.cancelled_at
        && !(event.is_league || event.is_weekly || event.is_quick_event)
        && !excludedEventStatuses.has(trimmed(event.event_status).toLowerCase())
        && (trimmed(event.registration_access) || 'public') === 'public'
        && (trimmed(event.sanction_status) || 'approved') === 'approved'
        && Boolean(start && end && end >= start && end >= today);
}

// Match the numeric placement overrides accepted by plan_admin_native_ranking_awards.
function validPlacementPoints(value) {
    return Number.isInteger(value) && value >= 0 && value <= 2147483647;
}

function divisionIssue(division, availableRules, draw) {
    const missing = [
        !division.ranking_tier_id && 'ranking tier',
        division.ranking_category == null && 'ranking category',
    ].filter(Boolean);
    if (missing.length) return `Missing ${missing.join(' and ')}.`;
    const rounds = availableRules.get(rulesKey(division.ranking_tier_id, division.ranking_category));
    if (!rounds) return 'No points rules are configured for this ranking tier and category.';

    const uncovered = [
        !rounds.has('winner') && !validPlacementPoints(draw?.placements?.['1st']) && 'winner',
        !rounds.has('finalist') && !validPlacementPoints(draw?.placements?.['2nd']) && 'runner-up',
    ].filter(Boolean);
    return uncovered.length ? `Missing points for the ${uncovered.join(' and ')}.` : null;
}

async function readByIds(ids, makeQuery, signal) {
    const rows = [];
    for (let offset = 0; offset < ids.length; offset += 100) {
        const batch = ids.slice(offset, offset + 100);
        rows.push(...await readAll(() => makeQuery(batch), signal));
    }
    return rows;
}

export async function loadUpcomingRankingSetup({ client, session, scopeId, signal, today = localToday() }) {
    const verifyAccess = async () => {
        signal?.throwIfAborted();
        try {
            await verifyPlayerAccountAccess(client, {
                userId: session?.user?.id, scopeId, isCurrent: () => !signal?.aborted,
            });
        } catch (error) {
            signal?.throwIfAborted();
            throw error;
        }
        signal?.throwIfAborted();
    };

    if (!today || dayKey(today) !== today) throw new Error('Choose a valid date for ranking setup.');
    await verifyAccess();

    const events = (await readAll(() => client.from('calendar').select(eventFields)
        .eq('is_manual', true).eq('is_visible', true).is('cancelled_at', null)
        .or(`end_date.gte.${today},and(end_date.is.null,start_date.gte.${today})`)
        .order('start_date').order('id'), signal)).filter(event => isEligibleEvent(event, today));

    const eventIds = events.map(event => event.id);
    const [divisions, draws] = await Promise.all([
        readByIds(eventIds, ids => client.from('tournament_divisions').select(divisionFields)
            .in('event_id', ids).order('event_id').order('sort_order').order('id'), signal),
        readByIds(eventIds, ids => client.from('draws').select('id,event_id,division_id,draw_kind,status,format,placements:scoring_rules->ranking_points->placements')
            .in('event_id', ids).eq('draw_kind', 'main').neq('status', 'archived').order('id'), signal),
    ]);

    const divisionsByEvent = new Map();
    for (const division of divisions) {
        const eventId = String(division.event_id);
        const group = divisionsByEvent.get(eventId) || [];
        group.push(division);
        divisionsByEvent.set(eventId, group);
    }
    const mainDraws = new Map(draws.map(draw => [drawKey(draw.event_id, draw.division_id), draw]));
    const candidates = events.flatMap(event => {
        const official = officialTiers.has(normalized(event.sapa_status));
        const linked = linkedToRankedIn(event);
        const eventDivisions = divisionsByEvent.get(String(event.id)) || [];
        const activeDivisions = eventDivisions.filter(division => division.is_active !== false && !division.cancelled_at);
        const supportsPoints = division => {
            const mainDraw = mainDraws.get(drawKey(event.id, division.id));
            if (mainDraw) return pointsDrawFormats.has(normalized(mainDraw.format));
            return !linked && !excludedDivisionFormats.has(normalized(division.format));
        };
        const eligibleDivisions = activeDivisions.filter(division => (official || hasRankingTags(division)) && supportsPoints(division));
        const needsDivisions = official && !linked && !activeDivisions.length
            && (!eventDivisions.length || eventDivisions.some(supportsPoints));
        return eligibleDivisions.length || needsDivisions ? [{ event, eligibleDivisions, needsDivisions }] : [];
    });

    const tierIds = [...new Set(candidates.flatMap(({ eligibleDivisions }) => eligibleDivisions
        .filter(division => division.ranking_tier_id && division.ranking_category != null)
        .map(division => division.ranking_tier_id)))];
    const rules = await readByIds(tierIds, ids => client.from('ranking_points_table').select('tier_id,category,round_code,schedule_version,ranking_tiers(revised_from)')
        .in('tier_id', ids).order('tier_id').order('category').order('round_code').order('schedule_version'), signal);
    await verifyAccess();

    return candidates.flatMap(({ event, eligibleDivisions, needsDivisions }) => {
        const availableRules = new Map();
        for (const rule of rules) {
            if (!sapaRuleApplies(rule, event.start_date)) continue;
            const key = rulesKey(rule.tier_id, rule.category);
            if (!availableRules.has(key)) availableRules.set(key, new Set());
            availableRules.get(key).add(rule.round_code);
        }
        const issues = needsDivisions
            ? [{ divisionId: null, divisionName: null, message: 'Add at least one division to configure ranking points.' }]
            : eligibleDivisions.flatMap(division => {
                const message = divisionIssue(division, availableRules, mainDraws.get(drawKey(event.id, division.id)));
                return message ? [{ divisionId: String(division.id), divisionName: division.name, message }] : [];
            });
        const { id, event_name, venue, start_date, end_date, sapa_status } = event;
        return issues.length ? [{ event: { id, event_name, venue, start_date, end_date, sapa_status }, issues }] : [];
    });
}
