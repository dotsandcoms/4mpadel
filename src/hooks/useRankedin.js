import { useState, useCallback } from 'react';
import { supabase } from '../supabaseClient';
import { normalizeRankedinMatchScore } from '../utils/rankedinMatchScore';
import { areRankedinResultsPublished, rankedinWinnersFromStandings } from '../utils/rankedinTournamentResults';
import { publicRankedinClasses, publicRankedinMatches, requiresRankedinPublication } from '../utils/rankedinDrawPublication';
import { SAPA_FALLBACK_RANKEDIN, fetchDefaultFederationRankedinConfig } from '../utils/federation';
import { rankedInPublicRankingsEnabled } from '../utils/publicRankingSource.js';
import { excludeProviderTournaments, keepCurrentProviderFixtures, providerParticipationTournamentId, readTournamentHandovers } from '../../mobile/src/lib/tournament-handovers.ts';

import {
    nativeCircuitRankingCategory, readNativeCircuitRankingEdition, readPreferredSapaMainRankingEdition,
    sapaMainRankingCategory, toSapaMainRankedinRows,
} from '../../mobile/src/lib/sapa-main-ranking-edition.ts';

// Rankedin API Base URL
const API_BASE = 'https://api.rankedin.com/v1';

/** Cached SAPA/default federation Rankedin IDs (DB first, hardcoded fallback). */
let rankedinConfigPromise = null;

/**
 * Resolve Rankedin events/rankings org IDs from the federations table.
 * @returns {Promise<{ eventsOrgId: string, rankingsOrgId: string }>}
 */
async function resolveRankedinOrgIds() {
    if (!rankedinConfigPromise) {
        rankedinConfigPromise = fetchDefaultFederationRankedinConfig()
            .then((c) => ({
                eventsOrgId: c.eventsOrgId || SAPA_FALLBACK_RANKEDIN.eventsOrgId,
                rankingsOrgId: c.rankingsOrgId || SAPA_FALLBACK_RANKEDIN.rankingsOrgId,
            }))
            .catch(() => ({
                eventsOrgId: SAPA_FALLBACK_RANKEDIN.eventsOrgId,
                rankingsOrgId: SAPA_FALLBACK_RANKEDIN.rankingsOrgId,
            }));
    }
    return rankedinConfigPromise;
}

/**
 * Parse Rankedin match dates. Live player-match payloads use DD/MM/YYYY HH:mm,
 * which `new Date(...)` rejects — that previously dropped all upcoming matches.
 */
const parseRankedinDateValue = (value) => {
    if (!value) return null;
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value;
    }
    const raw = String(value).trim();
    if (!raw) return null;

    if (raw.includes('T') || /^\d{4}-\d{2}-\d{2}/.test(raw)) {
        const iso = new Date(raw);
        if (!Number.isNaN(iso.getTime()) && iso.getFullYear() > 1) return iso;
    }

    const match = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (match) {
        const [, day, month, year, hours = '0', mins = '0', secs = '0'] = match;
        const d = new Date(
            Number(year),
            Number(month) - 1,
            Number(day),
            Number(hours),
            Number(mins),
            Number(secs),
        );
        if (!Number.isNaN(d.getTime()) && d.getFullYear() > 1) return d;
    }

    const fallback = new Date(raw);
    if (!Number.isNaN(fallback.getTime()) && fallback.getFullYear() > 1) return fallback;
    return null;
};

const formatRankedinMatchDate = (rawDate, fallbackIso) => {
    const tryFormat = (value) => {
        const d = parseRankedinDateValue(value);
        if (!d) return null;
        const day = String(d.getDate()).padStart(2, '0');
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const year = d.getFullYear();
        const hours = String(d.getHours()).padStart(2, '0');
        const mins = String(d.getMinutes()).padStart(2, '0');
        return {
            label: `${day}/${month}/${year} ${hours}:${mins}`,
            time: d.getTime(),
        };
    };
    return tryFormat(rawDate) || tryFormat(fallbackIso);
};

const getRankedinMatchSortTime = (match) => {
    const info = match.Info || {};
    const formatted = formatRankedinMatchDate(info.Date);
    if (formatted) return formatted.time;
    const eventStart = parseRankedinDateValue(info.EventStartDate);
    if (eventStart) return eventStart.getTime();
    return 0;
};

const sortPastMatchesLatestFirst = (matches) => (
    [...(matches || [])].sort((a, b) => getRankedinMatchSortTime(b) - getRankedinMatchSortTime(a))
);

const sortUpcomingMatchesSoonestFirst = (matches) => {
    const now = Date.now();
    return [...(matches || [])]
        .filter((match) => {
            const t = getRankedinMatchSortTime(match);
            return t > 0 && t >= now;
        })
        .sort((a, b) => getRankedinMatchSortTime(a) - getRankedinMatchSortTime(b));
};

const finalizeMatchesPayload = (payload, takeHistory) => {
    if (!payload?.length) return payload || [];
    return takeHistory ? sortPastMatchesLatestFirst(payload) : sortUpcomingMatchesSoonestFirst(payload);
};

// Global cache for the anonymous token to avoid redundant fetches
let cachedAnonymousToken = null;

/**
 * Custom fetch helper that implements a standard timeout and signal merging.
 */
const fetchWithTimeout = async (url, options = {}, timeout = 8000) => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    const mergedOptions = { cache: 'no-store', ...options };
    if (options.signal) {
        if (options.signal.aborted) {
            controller.abort();
        } else {
            options.signal.addEventListener('abort', () => controller.abort());
        }
    }
    mergedOptions.signal = controller.signal;

    try {
        const response = await fetch(url, mergedOptions);
        clearTimeout(timeoutId);
        return response;
    } catch (error) {
        clearTimeout(timeoutId);
        throw error;
    }
};

/**
 * Reads the trusted shared cache, falls back to the provider, and keeps a bounded
 * browser memory cache. Shared cache writes belong to authorised sync workers.
 */
const fetchWithCache = async (url, options = {}, cacheDurationMs = 1000 * 60 * 60 * 6, forceRefresh = false) => {
    const isLeaderboard = /\/ranking\/getrankingsasync\?/i.test(url);
    const maxCacheAgeMs = isLeaderboard ? Math.min(cacheDurationMs, 5 * 60 * 1000) : cacheDurationMs;
    // Retire leaderboard entries written by the old public-write cache path.
    const separator = url.includes('?') ? '&' : '?';
    const cacheKey = isLeaderboard ? url + separator + '_4m_cache_version=2' : url;
    const liveUrl = isLeaderboard
        ? url + separator + '_4m_refresh=' + Math.floor(Date.now() / (5 * 60 * 1000))
        : url;
    const usable = payload => !isLeaderboard || (Array.isArray(payload?.Payload) && payload.Payload.length > 0);
    // Workers own shared cache writes. Browser results stay in this bounded cache.
    const memory = fetchWithCache.memoryCache ??= new Map();
    const remember = (payload, updatedAt = Date.now()) => {
        if (!memory.has(cacheKey) && memory.size >= 200) memory.delete(memory.keys().next().value);
        memory.set(cacheKey, { payload, updatedAt });
        return payload;
    };
    if (!forceRefresh) {
        const saved = memory.get(cacheKey);
        if (saved && usable(saved.payload) && Date.now() - saved.updatedAt >= 0
            && Date.now() - saved.updatedAt < maxCacheAgeMs) return saved.payload;
        try {
            const { data } = await supabase.from('rankedin_cache')
                .select('payload, updated_at').eq('url', cacheKey).maybeSingle();
            const updatedAt = Date.parse(data?.updated_at);
            if (data && usable(data.payload) && Number.isFinite(updatedAt)
                && Date.now() - updatedAt >= 0 && Date.now() - updatedAt < maxCacheAgeMs) {
                return remember(data.payload, updatedAt);
            }
        } catch (error) {
            console.warn('RankedIn cache read failed:', error.message);
        }
    }
    try {
        const response = await fetchWithTimeout(liveUrl, options);
        if (!response.ok) throw new Error('Rankedin API status ' + response.status);
        const payload = await response.json();
        if (!usable(payload)) throw new Error('RankedIn rankings are temporarily unavailable');
        return remember(payload);
    } catch (liveError) {
        const saved = memory.get(cacheKey);
        if (saved && usable(saved.payload)) return saved.payload;
        try {
            const { data } = await supabase.from('rankedin_cache')
                .select('payload').eq('url', cacheKey).maybeSingle();
            if (data?.payload && usable(data.payload)) return data.payload;
        } catch (error) {
            console.warn('RankedIn fallback cache read failed:', error.message);
        }
        throw liveError;
    }
};


export const useRankedin = () => {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);

    const getTournamentStandings = useCallback(async (tournamentId) => {
        try {
            return await fetchWithCache(
                `${API_BASE}/tournament/GetStandingsAsync?id=${tournamentId}`,
                {},
                1000 * 60 * 2,
            );
        } catch (err) {
            console.warn('RankedIn standings publication status unavailable:', err);
            return null;
        }
    }, []);

    /**
     * Fetches the latest finished tournaments for SAPA.
     * @param {number} take Number of tournaments to fetch
     * @returns {Promise<Array>} Array of tournament objects
     */
    const getRecentTournaments = useCallback(async (take = 3) => {
        setLoading(true);
        setError(null);
        try {
            const { eventsOrgId } = await resolveRankedinOrgIds();
            const data = await fetchWithCache(
                `${API_BASE}/Organization/GetOrganisationEventsAsync?organisationId=${eventsOrgId}&IsFinished=true&Language=en&skip=0&take=${take}`
            );
            const events = data.payload || [];
            const published = await Promise.all(events.map(async (event) =>
                areRankedinResultsPublished(await getTournamentStandings(event.eventId))));
            return events.filter((_, index) => published[index]);
        } catch (err) {
            console.error('Error fetching recent tournaments:', err);
            setError(err.message);
            return [];
        } finally {
            setLoading(false);
        }
    }, [getTournamentStandings]);

    /**
     * Fetches standings and fixtures for a team league.
     * @param {string|number} teamleagueId 
     * @param {string|number} poolId 
     * @returns {Promise<Object>} Standings and matches data
     */
    const getTeamLeagueStandings = useCallback(async (teamleagueId, poolId) => {
        setLoading(true);
        setError(null);
        try {
            const data = await fetchWithCache(
                `${API_BASE}/teamleague/GetStandingsSectionAsync?teamleagueId=${teamleagueId}&poolid=${poolId}&language=en`
            );
            return data;
        } catch (err) {
            console.error("Rankedin TeamLeague Standings fetch error:", err);
            setError(err.message);
            return null;
        } finally {
            setLoading(false);
        }
    }, []);

    /**
     * Fetches teams and players for a team league.
     * @param {string|number} poolId 
     * @returns {Promise<Array>} Array of teams
     */
    const getTeamLeagueTeams = useCallback(async (poolId) => {
        setLoading(true);
        setError(null);
        try {
            return await fetchWithCache(
                `${API_BASE}/teamleague/GetPoolTeamsAsync?poolid=${poolId}&language=en`
            );
        } catch (err) {
            console.error("Rankedin TeamLeague Teams fetch error:", err);
            setError(err.message);
            return null;
        } finally {
            setLoading(false);
        }
    }, []);

    /**
     * Fetches individual game results for a team match.
     * @param {string|number} teamMatchId 
     * @returns {Promise<Array>} Array of matches
     */
    const getTeamMatchResults = useCallback(async (teamMatchId) => {
        try {
            const data = await fetchWithCache(
                `${API_BASE}/teamleague/GetTeamLeagueTeamsMatchesAsync?teamMatchId=${teamMatchId}&language=en`
            );
            // Data is usually an array of sections, the first one contains the matches
            return data[0]?.Matches?.Matches || [];
        } catch (err) {
            console.error("Rankedin TeamMatch Results fetch error:", err);
            return [];
        }
    }, []);

    /**
     * Fetches the upcoming tournaments for SAPA.
     * @returns {Promise<Array>} Array of upcoming tournament objects
     */
    const getUpcomingOrganisationEvents = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const { eventsOrgId } = await resolveRankedinOrgIds();
            const data = await fetchWithCache(
                `${API_BASE}/Organization/GetOrganisationEventsAsync?organisationId=${eventsOrgId}&IsFinished=false&Language=en&skip=0&take=100`
            );
            return data.payload || [];
        } catch (err) {
            console.error('Error fetching upcoming tournaments:', err);
            setError(err.message);
            return [];
        } finally {
            setLoading(false);
        }
    }, []);

    /**
     * Fetches the classes (e.g. Men's Pro, Mixed) available for a specific tournament.
     * @param {string|number} tournamentId 
     * @returns {Promise<Array>} Array of class objects
     */
    const getTournamentClasses = useCallback(async (tournamentId) => {
        setLoading(true);
        setError(null);
        try {
            const data = await fetchWithCache(
                `${API_BASE}/tournament/GetClassesAndDrawNamesAsync/?tournamentId=${tournamentId}`,
                {},
                1000 * 60 * 2 // 2 minutes cache
            );
            return publicRankedinClasses(tournamentId, data);
        } catch (err) {
            console.error('Error fetching tournament classes:', err);
            setError(err.message);
            return [];
        } finally {
            setLoading(false);
        }
    }, []);

    /**
     * Fetches the knockout bracket / draw data for a specific tournament class.
     * @param {string|number} tournamentClassId 
     * @param {number} drawStage
     * @param {number} drawStrength
     * @returns {Promise<Object>} Formatted draw data
     */
    const getDrawsForClass = useCallback(async (tournamentClassId, drawStage = 0, drawStrength = 0) => {
        setLoading(true);
        setError(null);
        try {
            const data = await fetchWithCache(
                `${API_BASE}/tournament/GetDrawsForStageAndStrengthAsync?tournamentClassId=${tournamentClassId}&drawStrength=${drawStrength}&drawStage=${drawStage}&isReadonly=true&language=en`,
                {},
                1000 * 60 * 2 // 2 minutes cache
            );
            // Return the raw data array so KnockoutBracket can parse BaseType (RoundRobin or Elimination)
            return data;
        } catch (err) {
            console.error('Error fetching draws for class:', err);
            setError(err.message);
            return null;
        } finally {
            setLoading(false);
        }
    }, []);

    /**
     * Fetches details for a specific tournament by ID.
     * @param {string|number} tournamentId 
     * @returns {Promise<Object>} Tournament object
     */
    const getTournamentDetails = useCallback(async (tournamentId) => {
        try {
            const { eventsOrgId } = await resolveRankedinOrgIds();
            // Check finished events
            const finishedData = await fetchWithCache(`${API_BASE}/Organization/GetOrganisationEventsAsync?organisationId=${eventsOrgId}&IsFinished=true&Language=en&skip=0&take=100`);
            let tour = finishedData.payload?.find(t => t.eventId.toString() === tournamentId.toString());

            if (tour) return tour;

            // Check upcoming/ongoing events
            const upcomingData = await fetchWithCache(`${API_BASE}/Organization/GetOrganisationEventsAsync?organisationId=${eventsOrgId}&IsFinished=false&Language=en&skip=0&take=100`);
            tour = upcomingData.payload?.find(t => t.eventId.toString() === tournamentId.toString());

            return tour || null;
        } catch (err) {
            console.error('Error fetching tournament details:', err);
            return null;
        }
    }, []);

    const getTournamentInfo = useCallback(async (tournamentId) => {
        try {
            const data = await fetchWithCache(`${API_BASE}/tournament/GetInfoAsync?id=${tournamentId}`, {}, 1000 * 60 * 5); // 5 minutes cache
            return data;
        } catch (err) {
            console.error('Error fetching tournament info:', err);
            return null;
        }
    }, []);

    /**
     * Fetches the latest rankings for a specific type and age group.
     * @param {number} rankingType 3 (Men), 4 (Women), 5 (Mixed)
     * @param {number} ageGroup 82 (Men-Main), 83 (Women-Main), 84 (Mixed-Main)
     * @param {number} take Number of players to fetch
     * @returns {Promise<Array>} Array of ranked players
     */
    const getOrganisationRankingSnapshot = useCallback(async (rankingType, ageGroup, take = 10, rankingId = null, { signal } = {}) => {
        const resolvedId = rankingId
            ?? (await resolveRankedinOrgIds()).rankingsOrgId
            ?? SAPA_FALLBACK_RANKEDIN.rankingsOrgId;
        signal?.throwIfAborted();
        const category = sapaMainRankingCategory(resolvedId, rankingType, ageGroup);
        const circuit = nativeCircuitRankingCategory(resolvedId, rankingType, ageGroup);
        const preferred = category ? await readPreferredSapaMainRankingEdition(supabase, category, take, signal) : null;
        const authored = circuit ? await readNativeCircuitRankingEdition(supabase, circuit, take, signal)
            : preferred?.source === 'native' ? preferred.edition : null;
        signal?.throwIfAborted();
        if (authored) return {
            source: 'native',
            edition: authored.edition,
            ...(authored.revision === undefined ? {} : { category: authored.category, revision: authored.revision }),
            rows: authored.rows.map(({ playerId, name, rank, points, change }) => ({
                FourMPlayerId: playerId, Name: name, Standing: rank, StandingDiff: change,
                ParticipantPoints: { Points: points },
            })),
        };
        if (preferred?.source === 'saved') {
            return { source: 'saved', edition: preferred.edition.edition, rows: toSapaMainRankedinRows(preferred.edition) };
        }
        if (!rankedInPublicRankingsEnabled) return { source: 'unpublished', edition: null, rows: [] };

        signal?.throwIfAborted();
        const providerTake = category || circuit ? Math.min(take, 1000) : take;
        const data = await fetchWithCache(
            `${API_BASE}/Ranking/GetRankingsAsync?rankingId=${resolvedId}&rankingType=${rankingType}&ageGroup=${ageGroup}&weekFromNow=0&language=en&skip=0&take=${providerTake}`,
            { signal },
        );
        signal?.throwIfAborted();
        return { source: 'provider', edition: null, rows: data.Payload || [] };
    }, []);

    const getOrganisationRankings = useCallback(async (rankingType, ageGroup, take = 10, rankingId = null) => {
        setLoading(true);
        setError(null);
        try {
            if (!rankedInPublicRankingsEnabled) {
                return (await getOrganisationRankingSnapshot(rankingType, ageGroup, take, rankingId)).rows;
            }
            const resolvedId = rankingId
                ?? (await resolveRankedinOrgIds()).rankingsOrgId
                ?? SAPA_FALLBACK_RANKEDIN.rankingsOrgId;
            const data = await fetchWithCache(
                `${API_BASE}/Ranking/GetRankingsAsync?rankingId=${resolvedId}&rankingType=${rankingType}&ageGroup=${ageGroup}&weekFromNow=0&language=en&skip=0&take=${take}`
            );
            return data.Payload || [];
        } catch (err) {
            console.error('Error fetching rankings:', err);
            setError(err.message);
            return [];
        } finally {
            setLoading(false);
        }
    }, [getOrganisationRankingSnapshot]);

    /**
     * Fetches player profile info including statistics.
     * @param {string} playerId Rankedin Player ID (e.g. R000328907)
     * @returns {Promise<Object>} Player profile data
     */
    const getPlayerProfile = useCallback(async (playerId, signal) => {
        if (!playerId) return null;
        setLoading(true);
        setError(null);
        try {
            const profileData = await fetchWithCache(`${API_BASE}/player/playerprofileinfoasync?rankedinId=${playerId}&language=en`, { signal });
            return profileData;
        } catch (err) {
            console.error('Error fetching player profile:', err);
            setError(err.message);
            return null;
        } finally {
            setLoading(false);
        }
    }, []);

    /**
     * Fetches events for a specific player by their Rankedin ID.
     * @param {string} playerId Rankedin Player ID (e.g. R000328907)
     * @returns {Promise<Array>} Array of player events
     */
    const getPlayerEventsAsync = useCallback(async (playerId, signal) => {
        if (!playerId) return [];
        setLoading(true);
        setError(null);
        try {
            // Step 1: Get internal PlayerId from string ID (e.g. R000328907)
            const profileData = await fetchWithCache(`${API_BASE}/player/playerprofileinfoasync?rankedinId=${playerId}&language=en`, { signal });
            const internalId = profileData.Header?.PlayerId;

            if (!internalId) throw new Error("Could not extract internal PlayerId");

            // Step 2: Fetch events using internal ID
            const data = await fetchWithCache(
                `${API_BASE}/player/ParticipatedEventsAsync?playerId=${internalId}&language=en&skip=0&take=100`,
                { signal },
                1000 * 60 * 15 // 15 minutes cache for events
            );

            const rawEvents = data.Payload || data.payload || [];

            const tournamentId = event => providerParticipationTournamentId({
                id: event.Id, providerUrl: event.Link, providerType: event.Type,
            });
            const handovers = await readTournamentHandovers(supabase, rawEvents.flatMap(event => tournamentId(event) ?? []), signal);
            if (signal?.aborted) return [];
            return excludeProviderTournaments(rawEvents, handovers, tournamentId).map(e => {
                const n = (e.Name || '').toLowerCase();
                let status = 'None';
                if (n.includes('fip')) status = 'FIP event';
                else if (n.includes('super gold') || n.includes('s gold') || n.includes('sgold')) status = 'Super Gold';
                else if (n.includes('major')) status = 'Major';
                else if (n.includes('gold')) status = 'Gold';
                else if (n.includes('bronze')) status = 'Bronze';
                else if (n.includes('key')) status = 'Key Event';

                return {
                    id: e.Id,
                    event_name: e.Name,
                    sapa_status: status,
                    start_date: e.StartDate,
                    end_date: e.EndDate || e.StartDate,
                    slug: e.Link ? e.Link.split('/').pop() : null,
                    eventId: e.Id, // For EventCard external link logic
                    providerTournamentId: tournamentId(e),
                    state: e.State
                };
            });
        } catch (err) {
            console.error('Error fetching player events:', err);
            setError(err.message);
            return [];
        } finally {
            setLoading(false);
        }
    }, []);

    /**
     * Fetches matches for a tournament, optionally filtered by class, stage, etc.
     * @param {Object} params { tournamentId, tournamentClassId, drawStage, drawStrength, isFinished }
     * @returns {Promise<Array>} Array of match objects
     */
    const getTournamentMatches = useCallback(async ({ tournamentId, tournamentClassId, drawStage, drawStrength, isFinished }) => {
        setLoading(true);
        setError(null);
        try {
            let url = `${API_BASE}/tournament/GetMatchesSectionAsync?Id=${tournamentId}&LanguageCode=en&IsReadonly=true`;
            if (tournamentClassId) url += `&tournamentClassId=${tournamentClassId}`;
            if (drawStage !== undefined) url += `&drawStage=${drawStage}`;
            if (drawStrength !== undefined) url += `&drawStrength=${drawStrength}`;
            if (isFinished !== undefined) url += `&isFinished=${isFinished}`;

            const data = await fetchWithCache(url, {}, 1000 * 60 * 2); // 2 minutes cache
            const classes = requiresRankedinPublication(tournamentId)
                ? await getTournamentClasses(tournamentId)
                : [];
            return publicRankedinMatches(tournamentId, data, classes);
        } catch (err) {
            console.error('Error fetching tournament matches:', err);
            setError(err.message);
            return [];
        } finally {
            setLoading(false);
        }
    }, [getTournamentClasses]);

    /** Fetch only the final standings that RankedIn has released publicly. */
    const getTournamentWinners = useCallback(async (tournamentId, standingsSnapshot = null) => {
        try {
            const standings = standingsSnapshot || await getTournamentStandings(tournamentId);
            if (!areRankedinResultsPublished(standings)) return [];
            const rankingId = standings.Rankings?.[0]?.Id || 0;
            const winners = await Promise.all((standings.Classes || []).slice(0, 24).map(async (division) => {
                try {
                    const results = await fetchWithCache(
                        `${API_BASE}/tournament/GetResultsAsync?tournamentId=${tournamentId}&classId=${division.Id}&rankingId=${rankingId}&language=en`,
                        {},
                        1000 * 60 * 2,
                    );
                    return rankedinWinnersFromStandings(standings, division, results);
                } catch (err) {
                    console.warn(`Published standings unavailable for ${division.Name}:`, err);
                    return null;
                }
            }));
            return winners.filter(Boolean);
        } catch (err) {
            console.error('Error fetching published winners:', err);
            return [];
        }
    }, [getTournamentStandings]);

    /**
     * Internal helper to fetch an anonymous token if not cached.
     */
    const getAnonymousToken = useCallback(async () => {
        if (cachedAnonymousToken) return cachedAnonymousToken;
        try {
            const data = await fetchWithCache(`${API_BASE}/player/getlayoutinfoasync?language=en`);
            if (data && data.AnonymousToken) {
                cachedAnonymousToken = data.AnonymousToken;
                return cachedAnonymousToken;
            }
        } catch (err) {
            console.error('Failed to fetch anonymous token:', err);
        }
        return null;
    }, []);

    /**
     * Fetches match history for a specific player by their Rankedin ID.
     * @param {string} rankedinId Rankedin Player ID (e.g. R000328907)
     * @param {boolean} takeHistory Whether to fetch past matches (true) or upcoming (false)
     * @param {number} take Number of matches to fetch
     * @returns {Promise<Array>} Array of matches
     */
    const getPlayerMatches = useCallback(async (rankedinId, takeHistory = true, take = 20, signal) => {
        if (!rankedinId) return [];
        setLoading(true);
        setError(null);
        try {
            // Step 0: Check custom player_matches cache. Covers both upcoming and history —
            // this table is also populated out-of-band by scripts/syncPlayerMatches.js (cron),
            // so a fresh cron write is picked up here without waiting on a live Rankedin call.
            {
                try {
                    const { data: cacheRow } = await supabase
                        .from('player_matches')
                        .select('*')
                        .eq('rankedin_id', rankedinId)
                        .maybeSingle();

                    if (cacheRow) {
                        // Each payload tracks its own freshness so a write to one (e.g. the
                        // cron refreshing upcoming matches) doesn't extend/reset the other's
                        // TTL. Falls back to the shared `updated_at` for rows written before
                        // the per-column timestamps existed (or if the migration hasn't run).
                        const specificTimestamp = takeHistory ? cacheRow.past_matches_updated_at : cacheRow.upcoming_matches_updated_at;
                        const effectiveTimestamp = specificTimestamp || cacheRow.updated_at;
                        const ageMs = effectiveTimestamp ? Date.now() - new Date(effectiveTimestamp).getTime() : Infinity;
                        // 5 minutes = 300000 ms
                        if (ageMs < 300000) {
                            const cachedPayload = takeHistory ? cacheRow.past_matches : cacheRow.upcoming_matches;
                            // Never trust an empty payload — a prior date-parse bug (and genuine
                            // transient API blanks) poisoned upcoming_matches to [] and hid live draws.
                            const isEmptyCache = Array.isArray(cachedPayload) && cachedPayload.length === 0;
                            if (cachedPayload !== null && cachedPayload !== undefined && !isEmptyCache) {
                                const payload = finalizeMatchesPayload(cachedPayload, takeHistory);
                                return takeHistory ? payload : keepCurrentProviderFixtures(supabase, payload, signal);
                            }
                        }
                    }
                } catch (cacheErr) {
                    console.warn("player_matches cache read error:", cacheErr);
                }
            }

            // Step 1: Get internal PlayerId
            const profileData = await fetchWithCache(`${API_BASE}/player/playerprofileinfoasync?rankedinId=${rankedinId}&language=en`, { signal });
            const internalId = profileData.Id || profileData.Header?.PlayerId;

            if (!internalId) throw new Error("Could not extract internal PlayerId");

            // Step 2: Get token for real data
            const token = await getAnonymousToken();

            // Step 3: Fetch matches
            const data = await fetchWithCache(
                `${API_BASE}/player/GetPlayerMatchesAsync?playerid=${internalId}&takehistory=${takeHistory}&skip=0&take=${take}&language=en`,
                {
                    signal,
                    headers: {
                        ...(token ? { 'x-anonymous-token': token } : {}),
                        'Accept': 'application/json'
                    }
                },
                takeHistory ? 1000 * 60 * 5 : 1000 * 60 * 5 // 5 minutes for both history and upcoming
            );

            let payload = data.Payload || [];

            // If we're fetching history and only got placeholders, use the tournament fallback
            const isPlaceholder = payload.length > 0 && payload.every(m => m.Info?.EventName === 'EventName');

            if (takeHistory && (payload.length === 0 || isPlaceholder)) {
                // FALLBACK: Fetch events and then their matches
                const events = await getPlayerEventsAsync(rankedinId, signal);
                const now = new Date();
                const pastEvents = events
                    .filter(e => new Date(e.start_date) < now)
                    .sort((a, b) => new Date(b.start_date) - new Date(a.start_date))
                    .slice(0, 5); // Limit to last 5 tournaments to avoid too many requests

                const historyMatches = [];
                const matchPromises = pastEvents.map(async (event) => {
                    try {
                        let url = `${API_BASE}/tournament/GetMatchesSectionAsync?Id=${event.id}&LanguageCode=en&IsReadonly=true`;
                        if (event.id === 68674 || event.id === '68674' || (event.event_name || '').toLowerCase().includes('north vs south')) {
                            url = `${API_BASE}/tournament/GetTournamentTeamsMatchesAsync?tournamentId=${event.id}&challengeId=6404918&language=en`;
                        }
                        const mData = await fetchWithCache(url, { signal });
                        const matches = (mData[0] && mData[0].Matches && mData[0].Matches.Matches) ? mData[0].Matches.Matches : (mData.Matches || []);

                        // Filter matches for THIS player AND only those already played
                        const filtered = matches.filter(m => {
                            const pId = internalId;
                            const isThisPlayer = (m.Challenger?.Player1Id === pId || m.Challenger?.Player2Id === pId ||
                                m.Challenged?.Player1Id === pId || m.Challenged?.Player2Id === pId);
                            // Only include in history if strictly played
                            return isThisPlayer && m.MatchResult?.IsPlayed;
                        });

                        const eventMatches = [];
                        // Normalize to match structure
                        filtered.forEach(m => {
                            const formatted = formatRankedinMatchDate(m.Date, event.start_date);
                            const formattedDate = formatted?.label || '';

                            // Determine if Team 1 (Challenger) won
                            const winnerId = m.MatchResult?.WinnerParticipantId || m.MatchResult?.Score?.WinnerParticipantId;
                            let firstWon = false;

                            if (winnerId) {
                                firstWon = (m.Challenger?.Id == winnerId || m.Challenger?.EventParticipantId == winnerId || m.Challenger?.Player1Id == winnerId);
                            } else if (m.MatchResult?.Score) {
                                const scoreObj = m.MatchResult.Score;
                                if (scoreObj.FirstParticipantScore !== undefined && scoreObj.SecondParticipantScore !== undefined) {
                                    firstWon = scoreObj.FirstParticipantScore > scoreObj.SecondParticipantScore;
                                } else {
                                    firstWon = scoreObj.IsFirstParticipantWinner !== undefined ? scoreObj.IsFirstParticipantWinner : m.MatchResult.IsFirstParticipantWinner;
                                }
                            } else {
                                firstWon = m.MatchResult?.IsFirstParticipantWinner;
                            }

                            const pId = internalId;

                            // Check if the current player is on Team 1 or Team 2 and if their team won
                            const isOnTeam1 = (m.Challenger?.Player1Id === pId || m.Challenger?.Player2Id === pId);
                            const playerIsWinner = isOnTeam1 ? firstWon : !firstWon;

                            eventMatches.push({
                                Info: {
                                    EventName: event.event_name,
                                    Date: formattedDate,
                                    EventStartDate: event.start_date,
                                    Challenger: {
                                        Name: m.Challenger?.Name,
                                        Id: m.Challenger?.Player1Id,
                                        IsWinner: firstWon
                                    },
                                    Challenger1: { Name: m.Challenger?.Player2Name, Id: m.Challenger?.Player2Id },
                                    Challenged: {
                                        Name: m.Challenged?.Name,
                                        Id: m.Challenged?.Player1Id,
                                        IsWinner: !firstWon
                                    },
                                    Challenged1: { Name: m.Challenged?.Player2Name, Id: m.Challenged?.Player2Id },
                                    Court: m.Court,
                                    Location: null,
                                    Venue: null,
                                    IsWinner: playerIsWinner // Add helper level winner flag
                                },
                                Score: normalizeRankedinMatchScore(m.MatchResult?.Score)
                            });
                        });
                        return eventMatches;
                    } catch (e) {
                        console.error(`Error fetching matches for event ${event.id}:`, e);
                        return [];
                    }
                });

                const results = await Promise.all(matchPromises);
                historyMatches.push(...results.flat());
                payload = historyMatches;
            }

            if (takeHistory && payload.length > 0) {
                payload = sortPastMatchesLatestFirst(payload);
            } else if (!takeHistory && payload.length > 0) {
                payload = sortUpcomingMatchesSoonestFirst(payload);
            }

            // The trusted syncPlayerMatches worker owns shared cache writes.
            // Browser-fetched match data is returned only to this caller.

            return takeHistory ? payload : keepCurrentProviderFixtures(supabase, payload, signal);
        } catch (err) {
            console.error('Error fetching player matches:', err);
            setError(err.message);
            return [];
        } finally {
            setLoading(false);
        }
    }, [getAnonymousToken, getPlayerEventsAsync]);

    const getTournamentParticipants = useCallback(async (tournamentId, classId, forceRefresh = false) => {
        try {
            const url = `${API_BASE}/tournament/GetPlayersForClassAsync?tournamentId=${tournamentId}&tournamentClassId=${classId}&language=en`;
            const data = await fetchWithCache(url, {}, 1000 * 60 * 2, forceRefresh); // 2 minutes cache

            if (data.Teams && data.Teams.length > 0) {
                return data.Teams.map(team => ({ Participant: team }));
            }
            return data.Participants || [];
        } catch (err) {
            console.error('Error fetching tournament participants:', err);
            return [];
        }
    }, []);

    const getTournamentPlayerTabs = useCallback(async (tournamentId, forceRefresh = false) => {
        try {
            const url = `${API_BASE}/tournament/GetPlayersTabAsync?id=${tournamentId}&language=en`;
            const data = await fetchWithCache(url, {}, 1000 * 60 * 2, forceRefresh); // 2 minutes cache
            return data || [];
        } catch (err) {
            console.error('Error fetching tournament player tabs:', err);
            return [];
        }
    }, []);

    /**
     * Fetches live match results and standings for a team-based tournament challenge.
     * @param {string|number} challengeId 
     * @returns {Promise<Object>} Team tournament results
     */
    const getTeamTournamentResults = useCallback(async (challengeId) => {
        setLoading(true);
        setError(null);
        try {
            // First get the actual tournament ID from the challenge ID
            const tourData = await fetchWithCache(`${API_BASE}/tournament/GetTournamentForChallengeAsync?challengeId=${challengeId}`);
            const tournamentId = tourData.TournamentId;

            if (!tournamentId) throw new Error("Could not find tournament for challenge");

            // Fetch Matches
            const matchUrl = `${API_BASE}/tournament/GetTournamentTeamsMatchesAsync?tournamentId=${tournamentId}&challengeId=${challengeId}&language=en`;
            const matchData = await fetchWithCache(matchUrl);

            // Fetch Standings
            const standingsUrl = `${API_BASE}/tournament/GeTournamentTeamMatchStandingsAsync?tournamentId=${tournamentId}&challengeId=${challengeId}&language=en`;
            let team1 = null;
            let team2 = null;
            try {
                const standingsData = await fetchWithCache(standingsUrl);
                if (standingsData && standingsData.ScoresViewModels && standingsData.ScoresViewModels.length >= 2) {
                    team1 = standingsData.ScoresViewModels[0];
                    team2 = standingsData.ScoresViewModels[1];

                    // Ensure North is Team1
                    if (team1.ParticipantName.toLowerCase().includes('south')) {
                        const temp = team1;
                        team1 = team2;
                        team2 = temp;
                    }
                }
            } catch (e) {
                console.warn("Standings fetch failed during team tournament query:", e);
            }

            const rawMatches = (matchData[0] && matchData[0].Matches && matchData[0].Matches.Matches) ? matchData[0].Matches.Matches : [];

            const formattedMatches = rawMatches.map(m => {
                const team1Name = m.Challenger ? [m.Challenger.Name, m.Challenger.Player2Name].filter(Boolean).join(' / ') : '';
                const team2Name = m.Challenged ? [m.Challenged.Name, m.Challenged.Player2Name].filter(Boolean).join(' / ') : '';

                let scoreText = 'Upcoming';
                let winnerTeamId = null;
                let isFinished = false;

                if (m.MatchResult && m.MatchResult.IsPlayed) {
                    isFinished = true;
                    if (m.MatchResult.Score && Array.isArray(m.MatchResult.Score.DetailedScoring) && m.MatchResult.Score.DetailedScoring.length > 0) {
                        scoreText = m.MatchResult.Score.DetailedScoring.map(s => `${s.FirstParticipantScore}-${s.SecondParticipantScore}`).join(' ');
                    } else if (m.MatchResult.Score && m.MatchResult.Score.FirstParticipantScore !== undefined && m.MatchResult.Score.SecondParticipantScore !== undefined) {
                        scoreText = `${m.MatchResult.Score.FirstParticipantScore}-${m.MatchResult.Score.SecondParticipantScore}`;
                    } else {
                        scoreText = 'Played';
                    }

                    if (m.MatchResult.Score && m.MatchResult.Score.IsFirstParticipantWinner === true) {
                        winnerTeamId = team1 ? team1.ParticipantId : null;
                    } else if (m.MatchResult.Score && m.MatchResult.Score.IsFirstParticipantWinner === false) {
                        winnerTeamId = team2 ? team2.ParticipantId : null;
                    }
                } else if (m.MatchResult && m.MatchResult.Score && Array.isArray(m.MatchResult.Score.DetailedScoring) && m.MatchResult.Score.DetailedScoring.length > 0) {
                    scoreText = m.MatchResult.Score.DetailedScoring.map(s => `${s.FirstParticipantScore}-${s.SecondParticipantScore}`).join(' ');
                }

                let formattedDate = 'Upcoming';
                if (m.Date) {
                    const d = new Date(m.Date);
                    const day = String(d.getDate()).padStart(2, '0');
                    const month = String(d.getMonth() + 1).padStart(2, '0');
                    const hours = String(d.getHours()).padStart(2, '0');
                    const mins = String(d.getMinutes()).padStart(2, '0');
                    formattedDate = `${day}/${month} ${hours}:${mins}`;
                }

                return {
                    Team1Players: team1Name,
                    Team2Players: team2Name,
                    Score: scoreText,
                    WinnerTeamId: winnerTeamId,
                    IsFinished: isFinished,
                    MatchDateFormatted: formattedDate,
                    CategoryName: 'Men-Doubles'
                };
            });

            return {
                Team1Id: team1 ? team1.ParticipantId : null,
                Team2Id: team2 ? team2.ParticipantId : null,
                Team1Score: team1 ? team1.Wins : 0,
                Team2Score: team2 ? team2.Wins : 0,
                Matches: formattedMatches
            };

        } catch (err) {
            console.error("Rankedin TeamTournament Results fetch error:", err);
            setError(err.message);
            return null;
        } finally {
            setLoading(false);
        }
    }, []);

    /**
     * Player ranking points breakdown from Rankedin.
     * showAll=false is "counted for ranking" (best 8). showAll=true is every event.
     * @param {string|number} rankingParticipantId
     * @param {number} ageGroup
     * @param {boolean} [showAll]
     * @returns {Promise<Array<{ date: string, name: string, class: string, place: string, event_type: string, points: number }>>}
     */
    const getParticipantPointsDetails = useCallback(async (rankingParticipantId, ageGroup, showAll = false) => {
        if (!rankingParticipantId || !ageGroup) return [];
        const take = 100;
        const rows = [];
        for (let skip = 0; ; skip += take) {
            const url = `${API_BASE}/ranking/getparticipantpointsdetailsasync?id=${rankingParticipantId}&agegroup=${ageGroup}&weekfromnow=0&showAll=${showAll ? 'true' : 'false'}&language=en&skip=${skip}&take=${take}`;
            const data = await fetchWithCache(url, {}, 1000 * 60 * 10);
            const page = data?.ParticipantWithPoints?.EventPoints?.Payload || [];
            rows.push(...page);
            if (page.length < take) break;
        }
        return rows.map((ep) => {
            const eventType = ep.EventPoint?.EventType;
            return {
                date: ep.EventPoint?.Date || '',
                name: ep.EventName || ep.EventPoint?.EventName?.split('|')[0]?.trim() || '',
                class: ep.EventPoint?.EventName?.split('| Class:')[1]?.trim() || '',
                place: ep.EventPoint?.Standing || '',
                event_type: eventType === 3 ? 'team league' : 'tournament',
                points: ep.EventPoint?.Points ? parseFloat(ep.EventPoint.Points) : 0,
            };
        });
    }, []);

    return {
        loading,
        error,
        getRecentTournaments,
        getUpcomingOrganisationEvents,
        getTournamentClasses,
        getDrawsForClass,
        getTournamentDetails,
        getTournamentInfo,
        getTournamentStandings,
        getOrganisationRankings,
        getOrganisationRankingSnapshot,
        getPlayerProfile,
        getPlayerEventsAsync,
        getTournamentWinners,
        getTournamentMatches,
        getTournamentParticipants,
        getTournamentPlayerTabs,
        getPlayerMatches,
        getTeamLeagueStandings,
        getTeamLeagueTeams,
        getTeamMatchResults,
        getTeamTournamentResults,
        getParticipantPointsDetails,
    };
};
