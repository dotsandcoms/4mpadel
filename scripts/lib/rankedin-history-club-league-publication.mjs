import { done, fingerprint, label, numericId, playerId, record, SourceIssue } from './rankedin-history-source.mjs';

const poolPageSize = 5;
const maximumId = '9223372036854775807';
const datePart = /^(\d{4})-(\d{2})-(\d{2})$/;
const timePart = /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)?$/;
const localDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit',
});
const issue = reason => new SourceIssue(`club_league_publication_${reason}`, { permanent: true });

export function clubLeaguePublicationId(value) {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
    const id = numericId(value);
    return id && (id.length < 19 || id.length === 19 && id <= maximumId) ? id : null;
}

function day(value) {
    if (!datePart.test(value ?? '') || value.startsWith('0000')) return null;
    const timestamp = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(+timestamp) || timestamp.toISOString().slice(0, 10) !== value ? null : value;
}

function dateLabel(value) {
    const text = label(value);
    const stamp = text?.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\S+))?$/);
    const local = text?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\S+))?$/);
    const date = stamp ? stamp[1] : local && `${local[3]}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}`;
    const time = stamp ? stamp[2] : local?.[4];
    return day(date) && (!time || timePart.test(time)) ? `${date}${time ? `T${time}` : ''}` : null;
}

const publicText = (value, maxLength) => {
    const text = label(value);
    return text && [...text].length <= maxLength && !/\p{Cc}/u.test(text) ? text : undefined;
};

export function publicClubLeagueSchedule(match) {
    if (match?.IsPublished !== true || match.ShowDate !== true || match.AwaitingAcceptDate !== false) return {};
    const date = dateLabel(match.Date);
    if (!date) return {};
    const court = publicText(match.Court, 160);
    return { dateLabel: date, ...(court && { court }) };
}

function publicPerson(value) {
    const name = publicText(value?.Name ?? value?.ParticipantName, 150);
    const direct = playerId(value?.RankedinId ?? value?.PlayerRankedinId);
    const fromPath = playerId(value?.PlayerUrl?.match?.(/^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?player\/(R\d{9})(?=[/?#]|$)/i)?.[1]
        ?? value?.ParticipantUrl?.match?.(/^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?player\/(R\d{9})(?=[/?#]|$)/i)?.[1]);
    const providerId = direct ?? fromPath;
    if (!name || !providerId || (direct && fromPath && direct !== fromPath)) throw issue('unverified_identity');
    return { name, providerId };
}

function entrants(values, pairSize) {
    if (!Array.isArray(values) || values.length !== pairSize) throw issue('unverified_identity');
    const players = values.map(publicPerson);
    const ids = players.map(p => p.providerId);
    if (new Set(ids).size !== pairSize) throw issue('unverified_identity');
    return { key: ids.slice().sort().join(':'), players };
}

function roundInfo(info, id) {
    if (info?.EventState !== 4) throw issue('unavailable');
    for (const identity of [info.ClubLeagueId, info.EventId]) {
        if (identity != null && clubLeaguePublicationId(identity) !== id) throw issue('scope');
    }
    const startsOn = dateLabel(info.StartDate)?.slice(0, 10);
    const endsOn = dateLabel(info.EndDate)?.slice(0, 10);
    if (!startsOn || !endsOn || endsOn < startsOn || endsOn >= localDate.format(new Date())
        || !Number.isSafeInteger(info.PlayersCount) || info.PlayersCount < 2) throw issue('incomplete_info');
    const hasExactTitle = clubLeaguePublicationId(info.ClubLeagueId ?? info.EventId) === id;
    const title = (hasExactTitle && publicText(info.EventName ?? info.Name, 300)) || `Club League ${id}`;
    return { title, startsOn, endsOn, playerCount: info.PlayersCount,
        noRanking: Array.isArray(info.Rankings) && info.Rankings.length === 0 };
}

function roundRoster(receipt, playerCount) {
    if (typeof receipt?.IsDoubles !== 'boolean' || !Array.isArray(receipt.Participants)) throw issue('incomplete_roster');
    const pairSize = receipt.IsDoubles ? 2 : 1;
    if (receipt.Participants.length * pairSize !== playerCount || receipt.Participants.length < 2) throw issue('incomplete_roster');
    const roster = new Map();
    const seen = new Set();
    for (const row of receipt.Participants) {
        const { key, players } = entrants([row?.Participant?.FirstPlayer, row?.Participant?.SecondPlayer].filter(Boolean), pairSize);
        if (players.some(p => seen.has(p.providerId))) throw issue('incomplete_roster');
        players.forEach(p => seen.add(p.providerId));
        roster.set(key, players);
    }
    return { roster, pairSize };
}

function scoreNumber(value) {
    const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function readScore(value) {
    const home = scoreNumber(value?.FirstParticipantScore);
    const away = scoreNumber(value?.SecondParticipantScore);
    if (home === null || away === null || home > 999 || away > 999) throw issue('unverified_score');
    return { home, away };
}

const transpose = ({ home, away }) => ({ home: away, away: home });

function publishedFixture(first, second, homeId, awayId) {
    const id = clubLeaguePublicationId(first?.MatchId);
    const challenge = clubLeaguePublicationId(first?.ChallengeId);
    if (!id || !challenge || id !== clubLeaguePublicationId(second?.MatchId) || challenge !== clubLeaguePublicationId(second?.ChallengeId)
        || first.IsPublished !== true || second.IsPublished !== true) throw issue('incomplete_fixtures');
    const home = first.MatchResults;
    const away = second.MatchResults;
    if (typeof home?.IsPlayed !== 'boolean' || home.IsPlayed !== away?.IsPlayed || home.HasCancellation !== false || away.HasCancellation !== false
        || first.AwaitingResultConfirmation !== false || second.AwaitingResultConfirmation !== false) throw issue('unverified_score');
    const fixture = { id, homeId, awayId, status: home.IsPlayed ? 'played' : 'unplayed' };
    const schedule = publicClubLeagueSchedule(first);
    if (fingerprint(schedule) === fingerprint(publicClubLeagueSchedule(second))) Object.assign(fixture, schedule);
    if (!home.IsPlayed) {
        if (home.HasScore !== false || away.HasScore !== false) throw issue('unverified_score');
        return fixture;
    }
    if (first.ShowResult !== true || second.ShowResult !== true || home.HasScore !== true || away.HasScore !== true
        || typeof home.IsFirstParticipantWinner !== 'boolean' || away.IsFirstParticipantWinner !== !home.IsFirstParticipantWinner) {
        throw issue('unverified_score');
    }
    const summary = readScore(home.Score);
    if (fingerprint(transpose(summary)) !== fingerprint(readScore(away.Score))) throw issue('unverified_score');
    const forward = home.Score?.DetailedScoring ?? [];
    const reverse = away.Score?.DetailedScoring ?? [];
    if (!Array.isArray(forward) || !Array.isArray(reverse) || forward.length > 9 || reverse.length > 9) throw issue('unverified_score');
    if (forward.length || reverse.length) {
        const sets = forward.map(readScore);
        if (fingerprint(sets.map(transpose)) !== fingerprint(reverse.map(readScore))) throw issue('unverified_score');
        fixture.sets = sets;
    } else fixture.scoreSummary = summary;
    return fixture;
}

function poolStandings(input, roster, pairSize) {
    if (!Array.isArray(input) || input.length < 2 || input.length > 100) throw issue('incomplete_standings');
    const entries = new Map();
    const ids = new Set();
    const standings = [];
    for (const row of input) {
        const { key } = entrants(pairSize === 1 ? [row] : [row?.DoublesPlayer1Model, row?.DoublesPlayer2Model], pairSize);
        const id = clubLeaguePublicationId(row.ParticipantId);
        const position = scoreNumber(row.Standing);
        const players = roster.get(key);
        const name = publicText(players?.map(p => p.name).join(' / '), 300);
        if (!id || ids.has(id) || !name || entries.has(key) || !position || position > input.length) throw issue('incomplete_standings');
        ids.add(id);
        entries.set(key, { id, name, players });
        const standing = { entryId: id, position };
        for (const [field, value] of Object.entries({ wins: row.Wins, draws: row.Draws, losses: row.Losses })) {
            if (value == null) continue;
            const count = scoreNumber(value);
            if (count === null || count >= input.length) throw issue('incomplete_standings');
            standing[field] = count;
        }
        standings.push(standing);
    }
    return { entries, standings };
}

function projectPool(raw, leagueId, roster, pairSize, seen) {
    const id = clubLeaguePublicationId(raw?.PoolId);
    const name = publicText(raw?.Name, 160);
    const grid = raw?.Pool;
    if (!id || !name || clubLeaguePublicationId(raw.ClubLeagueId) !== leagueId || (raw.TournamentId != null && Number(raw.TournamentId) !== 0)
        || seen.pools.has(id) || !Array.isArray(grid) || !grid.length || !grid.every(Array.isArray)) throw issue('incomplete_pools');
    const { entries, standings } = poolStandings(raw.Standings, roster, pairSize);
    const rows = grid.flatMap((row, index) => row[0]?.ParticipantCell == null ? [] : [{ index, key: entrants(row[0].ParticipantCell.Players, pairSize).key }]);
    const cols = grid[0].flatMap((cell, index) => cell?.ParticipantCell == null ? [] : [{ index, key: entrants(cell.ParticipantCell.Players, pairSize).key }]);
    const keys = new Set(rows.map(row => row.key));
    if (rows.length !== entries.size || cols.length !== entries.size || keys.size !== entries.size
        || [...entries.values()].some(entry => seen.entryIds.has(entry.id))
        || rows.some((row, i) => !entries.has(row.key) || row.key !== cols[i].key || seen.entries.has(row.key))
        || grid.flat().filter(cell => cell?.MatchCell != null).length !== rows.length * (rows.length - 1)) throw issue('incomplete_pools');
    const fixtures = [];
    for (let i = 0; i < rows.length; i++) {
        for (let j = i + 1; j < rows.length; j++) {
            const fixture = publishedFixture(grid[rows[i].index][cols[j].index]?.MatchCell, grid[rows[j].index][cols[i].index]?.MatchCell,
                entries.get(rows[i].key).id, entries.get(rows[j].key).id);
            if (seen.fixtures.has(fixture.id)) throw issue('incomplete_fixtures');
            seen.fixtures.add(fixture.id);
            fixtures.push(fixture);
        }
    }
    seen.pools.add(id);
    for (const key of keys) seen.entries.add(key);
    for (const { id } of entries.values()) seen.entryIds.add(id);
    return { id, name, entries: [...entries.values()], standings, fixtures };
}

function roundRankings(receipt, id, roster, pairSize) {
    if (clubLeaguePublicationId(receipt?.ClubLeagueId) !== id || !Array.isArray(receipt.Results)) throw issue('incomplete_standings');
    const current = receipt.Results.filter(row => row?.IsCurrentRoundParticipant === true);
    const keys = new Set(current.map(row => entrants(row.Players, pairSize).key));
    if (current.length !== roster.size || keys.size !== roster.size || [...keys].some(key => !roster.has(key))) throw issue('incomplete_standings');
    return Array.isArray(receipt.Rankings) && receipt.Rankings.length === 0;
}

async function readRound(id, source) {
    const info = roundInfo(await source.get('ClubLeague/GetClubleagueInfoAsync', { id, language: 'en' }), id);
    const { roster, pairSize } = roundRoster(await source.get('clubleague/GetClubleaguePlayersAsync', { id, language: 'en' }), info.playerCount);
    const seen = { pools: new Set(), entries: new Set(), entryIds: new Set(), fixtures: new Set() };
    const pools = [];
    let skip = 0;
    for (;;) {
        const page = await source.get('clubleague/GetClubLeaguePoolsPagedAsync', { clubleagueid: id, language: 'en', skip, take: poolPageSize });
        if (!Array.isArray(page) || page.length > poolPageSize || pools.length + page.length > 100) throw issue('incomplete_pools');
        if (!page.length) break;
        for (const raw of page) pools.push(projectPool(raw, id, roster, pairSize, seen));
        skip += page.length;
    }
    if (seen.entries.size !== roster.size) throw issue('incomplete_pools');
    const noRanking = roundRankings(await source.get('clubleague/GetClubLeagueRankingWithPlayersAsync', { ClubLeagueId: id, RankingId: 0 }), id, roster, pairSize);
    return { version: 1, leagueId: id, coverage: 'complete-published-round', title: info.title, startsOn: info.startsOn, endsOn: info.endsOn,
        pointsStatus: info.noRanking && noRanking ? 'not_linked' : 'unverified', pools };
}

export async function captureClubLeaguePublication(task, source) {
    const id = clubLeaguePublicationId(task.args.event_id);
    const key = 'clubleague:' + id;
    if (!id || task.args.event_key !== key || task.key !== `clubleague:publication:${id}`) return done([], [], 7, issue('scope').code);
    try {
        const publication = await readRound(id, source);
        if (fingerprint(await readRound(id, source)) !== fingerprint(publication)) throw issue('changed_during_capture');
        return done([record('event', `published-club-league:${id}`, { publication }, key)], [], 30);
    } catch (error) {
        if (!(error instanceof SourceIssue) || !error.code.startsWith('club_league_publication_')) throw error;
        return done([], [], 7, error.code);
    }
}
