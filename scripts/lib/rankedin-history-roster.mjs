import { label, numericId, playerId, SourceIssue } from './rankedin-history-source.mjs';

const unavailable = () => new SourceIssue('historical_roster_unavailable');
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const withheld = row => row?.IsPublished === false || row?.IsVisible === false || row?.IsHidden === true
    || row?.IsPrivate === true || row?.ShowResult === false;
const withdrawn = team => team.HasCancelation === true || team.HasCancellation === true
    || Boolean(team.Cancelation ?? team.Cancellation);

function publicRosterPlayer(source) {
    const name = label(source?.Name);
    if (!name || /^(bye|tbd|pending)$/i.test(name)) return null;
    const routeId = label(source.PlayerUrl)
        ?.match(/^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?player\/(R\d{9})(?=[/?#]|$)/i)?.[1];
    const rankedinId = playerId(source.RankedinId) ?? playerId(routeId);
    const countryCode = label(source.CountryShort);
    const country = /^[a-z]{2}$/i.test(countryCode ?? '') ? countryCode.toUpperCase() : null;
    return { name, ...(rankedinId && { rankedinId }), ...(country && { country }) };
}

function teamsFromRows(rows) {
    const seen = new Set();
    const teams = [];
    for (const raw of rows) {
        const team = raw?.Participant ?? raw;
        if (!object(team) || withheld(raw) || withheld(team) || withheld(team.FirstPlayer) || withheld(team.SecondPlayer)
            || Array.isArray(team.Players) && team.Players.some(withheld)) throw unavailable();
        if (withdrawn(team)) continue;
        const namedSides = 'FirstPlayer' in team || 'SecondPlayer' in team;
        const sides = namedSides ? [team.FirstPlayer, team.SecondPlayer] : team.Players;
        if (!Array.isArray(sides) || sides.length < 1 || sides.length > 2) throw unavailable();
        const [first, second] = sides.map(publicRosterPlayer);
        const memberCount = numericId(team.ParticipantsCount);
        const solo = memberCount === '1' || (namedSides ? team.SecondPlayer === null : sides.length === 1);
        const players = second ? [first, second] : [first];
        if (!first || (!second && !solo) || (memberCount && Number(memberCount) !== players.length)) throw unavailable();
        const identities = players.map((player, index) =>
            player.rankedinId ?? numericId(sides[index].Id) ?? numericId(sides[index].ParticipantId));
        if (players.length === 2 && identities[0] && identities[0] === identities[1]) throw unavailable();
        const entryId = numericId(team.EventParticipantId) ?? numericId(team.TournamentPlayerId)
            ?? numericId(team.TeamId) ?? numericId(team.Id)
            ?? (identities.every(Boolean) ? 'players:' + [...identities].sort().join(':') : null);
        if (!entryId || seen.has(entryId)) throw unavailable();
        seen.add(entryId);
        teams.push({ entryId, position: teams.length + 1, players });
    }
    return teams;
}

function verifiedTeams(response, providerId, classId) {
    if (!object(response) || response.HasMore === true || response.hasMore === true
        || response.AreParticipantsPublished === false || withheld(response)
        || (response.TournamentId != null && numericId(response.TournamentId) !== providerId)
        || (response.TournamentClassId != null && numericId(response.TournamentClassId) !== classId)
        || (response.ClassId != null && numericId(response.ClassId) !== classId)) throw unavailable();
    const { Participants, Teams } = response;
    if ((!Array.isArray(Participants) && !Array.isArray(Teams))
        || (Participants != null && !Array.isArray(Participants)) || (Teams != null && !Array.isArray(Teams))) throw unavailable();
    const rows = Teams?.length ? Teams : Participants ?? Teams;
    const total = response.TotalCount ?? response.totalCount;
    if (total != null && (!/^\d+$/.test(String(total)) || Number(total) !== rows.length)) throw unavailable();
    if (!rows.length && (total == null || Number(total) !== 0)) throw unavailable();
    const teams = teamsFromRows(rows);
    if (Participants?.length && Teams?.length
        && JSON.stringify(teams) !== JSON.stringify(teamsFromRows(Participants))) throw unavailable();
    return teams;
}

export async function captureTournamentRoster(source, providerId, classes, onVerifiedClass) {
    try {
        const tab = await source.get('tournament/GetPlayersTabAsync', { id: providerId, language: 'en' });
        if (!Array.isArray(tab)) throw unavailable();
        const ids = tab.map(item => numericId(item?.Id));
        if (ids.some(id => !id) || new Set(ids).size !== ids.length || classes.some(item => !ids.includes(item.Id))) throw unavailable();
        const roster = [];
        for (const division of classes) {
            const response = await source.get('tournament/GetPlayersForClassAsync', {
                tournamentId: providerId, tournamentClassId: division.Id, language: 'en',
            });
            const teams = verifiedTeams(response, providerId, division.Id);
            roster.push({ classId: division.Id, name: division.Name, teams });
            onVerifiedClass?.(division.Id, response);
        }
        return { rosterStatus: 'verified', roster };
    } catch (error) {
        if (!(error instanceof SourceIssue) || ['rate_limited', 'batch_deadline'].includes(error.code)) throw error;
        return { rosterStatus: 'unavailable' };
    }
}
