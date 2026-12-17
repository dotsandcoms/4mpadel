import { isTimedRoundRobin } from '../../../../../utils/matchFormat.js';
import { generateKnockoutDraft, generateGroupStageDraft } from '../../../../../utils/nativeDrawGenerator.admin.js';
import { moveDrawPreviewMatch, swapDrawPreviewPositions } from '../../../../../utils/drawPreviewEditing.js';
import { dedupePairRegistrations } from '../../../../../utils/drawPairing.js';
import { generateAmericano, americanoPlayers } from '../americano.js';
import { generateTeamAmericano, teamAmericanoPlayers } from '../teamAmericano.js';
import { resolvePlayerRanking } from '../playerRankingSelection.js';
import { nativeSapaSeedCategory } from '../../../competition/sapa-main-ranking-edition.ts';
import { qualificationSize } from '../../../../../utils/drawQualification.admin.js';

export function divisionEntries(data, divisionId, review = {}, rankingSource = 'active') {
    const profiles = new Map((data.players || []).map(p => [p.email?.toLowerCase(), p]));
    const rows = data.registrations.filter(r => r.division_id === divisionId && r.status !== 'withdrawn' && !review.excluded?.includes(r.id));
    const category = nativeSapaSeedCategory(rankingSource);
    const evidence = category !== null && review.native_seeding?.category === category && Array.isArray(review.native_seeding.entries)
        ? new Map(review.native_seeding.entries.map(row => [row.registrationId, row])) : null;
    const roster = evidence ? rows.filter(row => evidence.has(row.id)) : dedupePairRegistrations(rows);
    const entries = roster.map(r => {
        const one = profiles.get(r.email?.toLowerCase());
        const two = profiles.get(r.partner_email?.toLowerCase());
        const frozen = evidence?.get(r.id);
        return { id: r.id, source_registration_id: r.id,
            team_name: [r.full_name, r.partner_name].filter(Boolean).join(' / '), player_one_name: r.full_name, player_two_name: r.partner_name || null,
            player_one_id: category ? frozen?.players?.[0]?.playerId ?? null : one?.id ?? null,
            player_two_id: category ? frozen?.players?.[1]?.playerId ?? null : two?.id ?? null,
            seeding_value: category ? frozen?.points ?? null
                : resolvePlayerRanking(one, rankingSource).points + resolvePlayerRanking(two, rankingSource).points,
            snapshot: { registration_email: r.email, partner_email: r.partner_email },
        };
    });
    return entries.sort((a, b) => {
        const ai = review.seeds?.indexOf(a.source_registration_id) ?? -1;
        const bi = review.seeds?.indexOf(b.source_registration_id) ?? -1;
        return (ai < 0 ? 99999 : ai) - (bi < 0 ? 99999 : bi) || b.seeding_value - a.seeding_value || a.team_name.localeCompare(b.team_name);
    }).map((e, i) => ({ ...e, seed_number: i + 1 }));
}

export function generateDivisionDraw(data, divisionId, configuration, review, uuid = () => crypto.randomUUID(), random = Math.random) {
    const format = configuration.format;
    const rows = data.registrations.filter(r => r.division_id === divisionId && r.status !== 'withdrawn' && !review.excluded?.includes(r.id)).map(r => ({ ...r, draw_exception: review.exceptions?.[r.id] }));
    if (['americano', 'team_americano'].includes(format)) {
        const source = format === 'americano' ? rows : divisionEntries(data, divisionId, review, configuration.ranking_source || 'active').map(e => rows.find(r => r.id === e.source_registration_id));
        const players = (format === 'americano' ? americanoPlayers(source) : teamAmericanoPlayers(source)).map(p => {
            const r = source.find(r => String(r.id) === p.id.replace(':partner', ''));
            return { ...p, email: p.id.endsWith(':partner') ? r?.partner_email : r?.email };
        });
        const options = { points: Number(configuration.points || 24), courts: Math.max(1, Math.min(Number(configuration.courts || 1), Math.floor(players.length / 4))) };
        const rotation = format === 'americano' ? generateAmericano(players, { ...options, ...(configuration.rounds ? { rounds: Number(configuration.rounds) } : {}) }) : generateTeamAmericano(players, options);
        return { format: 'americano', rotation, entries: [], groups: [], matches: [] };
    }
    const entries = divisionEntries(data, divisionId, review, configuration.ranking_source || 'active');
    const category = nativeSapaSeedCategory(configuration.ranking_source);
    if (category && (review.native_seeding?.category !== category || !Array.isArray(review.native_seeding.entries) || !Array.isArray(review.seeds)
        || review.seeds.length !== entries.length || review.native_seeding.entries.length !== entries.length
        || new Set(review.seeds).size !== entries.length || entries.some((entry, index) => entry.source_registration_id !== review.seeds[index]))) {
        throw new Error('Review and confirm the 4M rankings and seed order for this division before generating a draw.');
    }
    const seen = new Set();
    for (const e of entries) {
        if (!e.player_two_name || !e.snapshot.partner_email) throw new Error(`${e.team_name}: add a partner in Players first.`);
        for (const email of [e.snapshot.registration_email, e.snapshot.partner_email]) {
            const key = email?.trim().toLowerCase();
            if (!key || seen.has(key)) throw new Error('Each player must belong to exactly one team in this division.');
            seen.add(key);
        }
    }
    if (format === 'group_only' && Number(configuration.groups || 1) >= entries.length) {
        throw new Error('Use fewer groups. Choose one group for all teams to play each other.');
    }
    const draft = format === 'knockout'
        ? generateKnockoutDraft(entries, { seedingMethod: 'manual', seededCount: configuration.seeded_team_count ?? Math.min(8, entries.length), plateMode: configuration.plate_mode || 'none', placementPlayoff: configuration.playoff_mode || 'none', random })
        : generateGroupStageDraft(entries, { format, timedGames: isTimedRoundRobin(configuration), groupCount: Number(configuration.groups || 1), groupSeeding: configuration.group_seeding || 'snake', seedingMethod: 'manual', seededCount: configuration.seeded_team_count ?? Math.min(8, entries.length) });
    if (format === 'group_knockout') {
        const mode = configuration.qualification?.mode ?? 'fixed';
        const places = Number(configuration.advancers);
        const extras = Number(configuration.qualification?.extras ?? 0);
        const sizes = draft.groups.map(group => group.entries.length);
        if (!['fixed', 'all', 'best_placed'].includes(mode)) throw new Error('Choose a supported qualification method.');
        if (mode !== 'all' && (!Number.isInteger(places) || places < 1 || places > Math.min(...sizes))) {
            throw new Error('The qualifier count must fit the smallest group.');
        }
        const size = qualificationSize(sizes, mode, places, extras);
        if (mode === 'best_placed' && (places * sizes.length < 2 || Math.min(...sizes) < 2
            || !Number.isInteger(extras) || extras < 1 || extras > size.candidates)) {
            throw new Error('Choose the number of eligible best-placed teams to advance.');
        }
        if (size.total < 2) throw new Error('At least two teams must advance to elimination.');
    }
    return persistableDraft(draft, format, uuid);
}

export function swapDivisionPreviewPositions(preview, from, to) {
    return editDivisionPreview(preview, draft => swapDrawPreviewPositions(draft, from, to));
}

export function moveDivisionPreviewMatch(preview, fromKey, toKey) {
    return editDivisionPreview(preview, draft => moveDrawPreviewMatch(draft, fromKey, toKey));
}

function editDivisionPreview(preview, edit) {
    const entriesById = new Map(preview.entries.map(entry => [entry.id, entry]));
    const hydrated = preview.matches.map(match => ({
        ...match,
        entry_one: entriesById.get(match.entry_one_id) || null,
        entry_two: entriesById.get(match.entry_two_id) || null,
    }));
    const draft = { ...preview, matches: hydrated };
    const revised = edit(draft);
    if (revised === draft) return preview;
    if (revised.matches.some(match => match.stage === 'knockout' && match.round_number === 1 && !match.entry_one_id && !match.entry_two_id)) {
        throw new Error('Each opening match needs at least one team. Choose a different position.');
    }
    return { ...preview, matches: preview.matches.map((match, index) => {
        const next = revised.matches[index];
        const openingBye = next.stage === 'knockout' && next.round_number === 1 && next.result_type === 'walkover';
        return { ...match, entry_one_id: next.entry_one_id, entry_two_id: next.entry_two_id,
            winner_entry_id: openingBye ? next.winner_entry_id : null,
            status: openingBye ? 'walkover' : 'pending', result_type: openingBye ? 'walkover' : null };
    }) };
}

export function persistableDraft(draft, format, uuid = () => crypto.randomUUID()) {
    const groupIds = new Map((draft.groups || []).map(g => [g.key, uuid()]));
    const entryIds = new Map(draft.entries.map(e => [e.source_registration_id || e.id, uuid()]));
    const matchKey = m => m.group_key ? m.group_key + ":" + m.key : m.key;
    const matchIds = new Map(draft.matches.map(m => [matchKey(m), uuid()]));
    const id = e => e ? entryIds.get(e.source_registration_id || e.id) : null;
    const entries = draft.entries.map(e => ({ ...e, id: id(e), group_id: groupIds.get(e.group_key) || groupIds.get((draft.groups || []).find(g => g.entries.some(x => (x.source_registration_id || x.id) === (e.source_registration_id || e.id)))?.key) || null }));
    const matches = draft.matches.map(m => ({ id: matchIds.get(matchKey(m)), key: matchKey(m), stage: m.stage, round_code: m.round_code || `r${m.round_number}`, round_label: m.round_label || `Round ${m.round_number}`, round_number: m.round_number,
        bracket_position: m.bracket_position, group_id: groupIds.get(m.group_key) || null,
        entry_one_id: id(m.entry_one), entry_two_id: id(m.entry_two), winner_entry_id: id(m.winner),
        status: m.result_type === 'walkover' ? 'walkover' : 'pending', result_type: m.result_type,
        winner_to_match_id: matchIds.get(m.winner_to_match_key) || null, winner_to_slot: m.winner_to_slot || null,
        loser_to_match_id: matchIds.get(m.loser_to_match_key) || null, loser_to_slot: m.loser_to_slot || null,
    }));
    return { format, entries, matches, groups: (draft.groups || []).map((g, i) => ({ id: groupIds.get(g.key), name: g.name, display_order: i })) };
}

/** Use final group positions; retain entrant IDs and provisional scheduling keys. */
export function generateElimination(data, draw) {
    if ((draw.scoring_rules?.qualification?.mode ?? 'fixed') !== 'fixed') {
        throw new Error('Review ranked qualification before creating the elimination bracket.');
    }
    const groups = [...new Set(data.entries.filter(e => e.draw_id === draw.id && e.group_id).map(e => e.group_id))].sort();
    const qualifiers = Array.from({ length: Number(draw.advancers_per_group) }, (_, position) => groups.map(group => {
        const standing = data.standings.find(s => s.draw_id === draw.id && s.group_id === group && s.position === position + 1);
        if (!standing || standing.requires_manual_resolution) throw new Error('Resolve tied group standings before creating elimination matches.');
        return data.entries.find(e => e.id === standing.entry_id);
    })).flat();
    return generateRankedElimination(qualifiers, draw);
}

export function needsReviewedGroupQualification(draw) {
    const rules = draw.scoring_rules;
    const plates = rules?.plate_mode;
    return (rules?.qualification?.mode ?? 'fixed') !== 'fixed'
        || (Array.isArray(plates) ? plates.length > 0 : Boolean(plates && plates !== 'none'))
        || Boolean(rules?.playoff_mode && rules.playoff_mode !== 'none');
}

export function canOpenGroupQualification(data, draw, host = data.hostDrawPreparation === true) {
    if (!data.capabilities.includes('draws') || draw?.draw_kind !== 'main' || draw.format !== 'group_knockout'
        || !['published', 'in_progress'].includes(draw.status) || String(draw.event_id) !== String(data.event.id)) return false;
    const division = data.divisions.find(item => item.id === draw.division_id);
    const event = data.event;
    const status = String(event.event_status || '').toLowerCase();
    if (!division || division.is_active === false || division.cancelled_at
        || (division.event_id != null && String(division.event_id) !== String(event.id))
        || event.is_manual === false || event.cancelled_at || ['cancelled', 'canceled', 'withdrawn', 'archived'].includes(status)) return false;
    if (host && (event.is_visible !== true || ['draft', 'pending', 'private'].includes(status)
        || (event.registration_access && event.registration_access !== 'public')
        || (event.sanction_status && event.sanction_status !== 'approved'))) return false;
    return !data.matches.some(match => match.draw_id === draw.id && match.stage === 'knockout');
}

export function generateRankedElimination(qualifiers, draw) {
    const draft = generateKnockoutDraft(qualifiers.map((e, i) => ({ ...e, seed_number: i + 1 })), { seedingMethod: 'manual', separateGroups: true, plateMode: draw.scoring_rules?.plate_mode || 'none', placementPlayoff: draw.scoring_rules?.playoff_mode || 'none' });
    const ids = new Map(draft.matches.map(m => [m.key, crypto.randomUUID()]));
    return draft.matches.map(m => ({ id: ids.get(m.key), key: m.key, stage: m.stage, round_code: m.round_code, round_label: m.round_label, round_number: m.round_number, bracket_position: m.bracket_position,
        entry_one_id: m.entry_one?.id || null, entry_two_id: m.entry_two?.id || null, winner_entry_id: m.winner?.id || null, status: m.status, result_type: m.result_type,
        winner_to_match_id: ids.get(m.winner_to_match_key) || null, winner_to_slot: m.winner_to_slot || null, loser_to_match_id: ids.get(m.loser_to_match_key) || null, loser_to_slot: m.loser_to_slot || null }));
}
