import { resolveSapaMainRanking } from '../../mobile/src/lib/sapa-main-ranking.ts';
import { nativeSapaSeedCategory } from '../../mobile/src/lib/sapa-main-ranking-edition.ts';
import { matchingPublishedSeed, readPublishedEventSeeds } from '../../mobile/src/lib/sapa-main-draw-seeds.ts';
import { resolvePlayerRanking } from './playerRankingSelection.js';

export { readPublishedEventSeeds as readPublishedNativeSeeds };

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

export function nativeSeedDivisions(divisions, participants, profiles, published) {
    return Object.fromEntries(divisions.map(division => {
        const rankingSource = division.SeedingRankingSource || 'active';
        const saved = published?.get(String(division.Id));
        const usesPublishedSeeding = Boolean(saved?.edition || nativeSapaSeedCategory(rankingSource));
        const protectedTeams = saved?.teams.filter(team => team.seed != null).map(team => ({ ...team, explicit: true }));
        const savedByRegistration = new Map((protectedTeams || []).filter(entry => entry.registrationId).map(entry => [`local_${entry.registrationId}`, entry]));
        const teams = (participants[division.Id] || []).map(item => {
            const entry = item.Participant || {};
            const players = Array.isArray(entry.Players) ? entry.Players : [];
            if (usesPublishedSeeding) {
                const registrationIds = players.map(player => player.RegistrationId).filter(Boolean);
                if (entry.Id?.startsWith('local_')) registrationIds.push(entry.Id.slice('local_'.length));
                const receipt = saved && matchingPublishedSeed(saved.teams, registrationIds, players.map(player => player.Name));
                return { id: entry.Id, name: entry.Name, seed: receipt?.seed ?? null, totalPoints: receipt?.totalPoints ?? null, explicit: receipt?.seed != null };
            }
            const receipt = savedByRegistration.get(entry.Id);
            const seed = saved ? receipt?.seed ?? null : positiveOrdinal(entry.Seed) ?? positiveOrdinal(item.Ranking);
            const totalPoints = saved ? receipt?.totalPoints ?? null
                : players.reduce((sum, player) => sum + resolvePlayerRanking(eventSeedProfile(player, profiles, true), rankingSource).points, 0);
            return { id: entry.Id, name: entry.Name, seed, totalPoints, explicit: seed !== null };
        });
        if (!saved && !usesPublishedSeeding) {
            const occupied = new Set(teams.filter(team => team.explicit).map(team => team.seed));
            let seed = 1;
            teams.filter(team => !team.explicit && team.totalPoints > 0).sort((a, b) => b.totalPoints - a.totalPoints).forEach(team => {
                while (occupied.has(seed)) seed++;
                team.seed = seed++;
            });
        }
        return [division.Id, {
            name: division.Name, teams, topTeams: protectedTeams ?? teams.filter(team => team.seed != null),
            genderLabel: divisionGender(division) || 'men', usesPublishedSeeding,
            awaitingPublication: usesPublishedSeeding && !saved, seedEdition: saved?.edition,
        }];
    }));
}

export function nativeTopSeeds(divisions, gender) {
    const groups = Object.values(divisions).filter(division => division.genderLabel === gender);
    const teams = groups.flatMap(division => division.topTeams.map(team => ({ ...team,
        divisionName: groups.length > 1 ? division.name : null, seedEdition: division.seedEdition,
    })));
    return teams.sort((a, b) => groups.length === 1 ? a.seed - b.seed
        : Number(b.explicit) - Number(a.explicit) || (a.explicit ? a.seed - b.seed : b.totalPoints - a.totalPoints)).slice(0, 4);
}
