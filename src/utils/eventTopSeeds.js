import { resolveSapaMainRanking } from '../../mobile/src/lib/sapa-main-ranking.ts';
import { fetchAllRows } from './fetchAllRows.js';
import { resolvePlayerRanking } from './playerRankingSelection.js';

const text = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const playerId = value => /^r\d+$/.test(text(value)) ? text(value) : '';
const participantId = player => player?.RankedinId ? playerId(player.RankedinId) : playerId(player?.Id);
const positiveOrdinal = value => {
    const parsed = Number(value);
    return /^\d+$/.test(String(value ?? '').trim()) && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

function rememberUnique(map, key, value) {
    if (key) map.set(key, map.has(key) ? null : value);
}

export function indexEventSeedProfiles(profiles) {
    const ids = new Map();
    const names = new Map();
    for (const profile of profiles) {
        rememberUnique(ids, playerId(profile.rankedin_id), profile);
        rememberUnique(names, text(profile.name), profile);
    }
    return { ids, names };
}

export function eventSeedProfile(player, profiles, isManual) {
    const id = participantId(player);
    if (id) return profiles.ids.get(id) || null;
    return isManual && !player?.RankedinId ? profiles.names.get(text(player?.Name)) || null : null;
}

function divisionGender(division) {
    const label = (text(division.Gender) + ' ' + text(division.Name)).replace(/[’'`]/g, '');
    if (/\b(women|womens|ladies|female|girls?)\b/.test(label)) return 'women';
    if (/\bmixed\b/.test(label)) return 'mixed';
    if (/\b(men|mens|male|boys?)\b/.test(label)) return 'men';
    return null;
}

const seedOrder = (a, b) => a.priority - b.priority || a.value - b.value;

export function legacyTopSeeds(divisions, participants, profiles) {
    const men = divisions.filter(division => divisionGender(division) === 'men');
    const neutral = divisions.filter(division => !divisionGender(division));
    const open = neutral.filter(division => /open|advanced|pro/i.test(division.Name || ''));
    const target = [men, open, neutral, divisions].find(group => group.length) || [];
    const candidates = [];
    for (const division of target) {
        for (const [entryIndex, item] of (participants[division.Id] || []).entries()) {
            const entry = item.Participant || {};
            const players = Array.isArray(entry.Players) && entry.Players.length ? entry.Players : entry.FirstPlayer || entry.SecondPlayer
                ? [entry.FirstPlayer, entry.SecondPlayer] : [entry];
            const seed = positiveOrdinal(entry.Seed);
            const eventRank = positiveOrdinal(item.Ranking);
            for (const [index, player] of players.entries()) {
                if (!text(player?.Name)) continue;
                const ranking = resolveSapaMainRanking(eventSeedProfile(player, profiles, false));
                const rank = eventRank ?? ranking?.rank ?? null;
                if (seed === null && rank === null) continue;
                candidates.push({
                    key: participantId(player) || `${division.Id}:${entryIndex}:${index}`,
                    name: player.Name, seed, rank,
                    country: [player.Country?.ISOCode, player.CountryShort].map(text).find(value => /^[a-z]{2}$/.test(value)) || 'za',
                    priority: seed !== null ? 0 : eventRank !== null ? 1 : 2,
                    value: seed ?? rank,
                });
            }
        }
    }
    const distinct = new Map();
    candidates.sort(seedOrder).forEach(seed => {
        if (!distinct.has(seed.key)) distinct.set(seed.key, seed);
    });
    return [...distinct.values()].slice(0, 4);
}

export async function readPublishedNativeSeeds(client, eventId) {
    const draws = await fetchAllRows(() => client.from('draws').select('id,division_id,format')
        .eq('event_id', eventId).eq('draw_kind', 'main').in('status', ['published', 'in_progress', 'completed']).order('id'));
    const divisions = new Map(draws.map(draw => [String(draw.division_id), []]));
    const seedable = draws.filter(draw => draw.format !== 'americano');
    if (!seedable.length) return divisions;
    const byDrawId = new Map(seedable.map(draw => [draw.id, divisions.get(String(draw.division_id))]));
    const entries = await fetchAllRows(() => client.from('draw_entries').select('id,draw_id,source_registration_id,team_name,seed_number,seeding_value')
        .in('draw_id', seedable.map(draw => draw.id)).order('id'));
    for (const entry of entries) {
        const seed = positiveOrdinal(entry.seed_number);
        if (seed === null) continue;
        byDrawId.get(entry.draw_id)?.push({
            id: entry.id, registrationId: entry.source_registration_id, name: entry.team_name, seed,
            totalPoints: entry.seeding_value == null ? null : Number(entry.seeding_value), explicit: true,
        });
    }
    return divisions;
}

export function nativeSeedDivisions(divisions, participants, profiles, published) {
    return Object.fromEntries(divisions.map(division => {
        const rankingSource = division.SeedingRankingSource || 'active';
        const saved = published?.get(String(division.Id));
        const savedByRegistration = new Map((saved || []).filter(entry => entry.registrationId).map(entry => [`local_${entry.registrationId}`, entry]));
        const teams = (participants[division.Id] || []).map(item => {
            const entry = item.Participant || {};
            const players = Array.isArray(entry.Players) ? entry.Players : [];
            const receipt = savedByRegistration.get(entry.Id);
            const seed = saved ? receipt?.seed ?? null : positiveOrdinal(entry.Seed) ?? positiveOrdinal(item.Ranking);
            const totalPoints = saved ? receipt?.totalPoints ?? null
                : players.reduce((sum, player) => sum + resolvePlayerRanking(eventSeedProfile(player, profiles, true), rankingSource).points, 0);
            return { id: entry.Id, name: entry.Name, seed, totalPoints, explicit: seed !== null };
        });
        if (!saved) {
            const occupied = new Set(teams.filter(team => team.explicit).map(team => team.seed));
            let seed = 1;
            teams.filter(team => !team.explicit && team.totalPoints > 0).sort((a, b) => b.totalPoints - a.totalPoints).forEach(team => {
                while (occupied.has(seed)) seed++;
                team.seed = seed++;
            });
        }
        return [division.Id, { name: division.Name, teams, topTeams: saved ?? teams.filter(team => team.seed != null), genderLabel: divisionGender(division) || 'men' }];
    }));
}

export function nativeTopSeeds(divisions, gender) {
    const groups = Object.values(divisions).filter(division => division.genderLabel === gender);
    const teams = groups.flatMap(division => division.topTeams.map(team => ({ ...team, divisionName: groups.length > 1 ? division.name : null })));
    return teams.sort((a, b) => groups.length === 1 ? a.seed - b.seed
        : Number(b.explicit) - Number(a.explicit) || (a.explicit ? a.seed - b.seed : b.totalPoints - a.totalPoints)).slice(0, 4);
}
