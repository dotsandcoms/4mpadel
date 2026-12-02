const id = value => /^[1-9]\d*$/.test(String(value ?? '')) ? String(value) : null;
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

async function verifyActor(client, actorId, signal) {
    if (signal?.aborted) throw new Error('Reopen the league to continue.');
    const { data, error } = await client.auth.getUser();
    if (error || !actorId || data?.user?.id !== actorId || signal?.aborted) {
        throw new Error('Your signed-in account changed. Reopen the league to continue.');
    }
}

export function reviewCaptainPairs(pairs, roster, gameCount) {
    const players = new Set(roster.map(player => id(player.id)));
    if (!Array.isArray(pairs) || pairs.length !== gameCount) throw new Error('Choose a pair for every game.');
    return Array.from(pairs, (pair, index) => {
        const [first, second] = Array.isArray(pair) ? pair.map(id) : [];
        if (pair?.length !== 2 || !first || !second || first === second || !players.has(first) || !players.has(second)) {
            throw new Error(`Choose two different players from your team for Game ${index + 1}.`);
        }
        return [first, second];
    });
}

export async function readCaptainLineups(client, season, actorId, signal) {
    try {
        if (season?.state !== 'published' || !id(season.eventId) || !actorId) return null;
        await verifyActor(client, actorId, signal);
        const request = client.rpc('get_my_native_team_league_lineups', { p_event: id(season.eventId) });
        const { data, error } = await (signal && typeof request.abortSignal === 'function' ? request.abortSignal(signal) : request);
        if (error || !data) return null;
        await verifyActor(client, actorId, signal);
        if (id(data.eventId) !== id(season.eventId) || !uuid(data.teamId)
            || data.gamesPerFixture !== season.rules.gamesPerFixture || !Number.isInteger(data.gamesPerFixture)
            || data.gamesPerFixture < 1 || data.gamesPerFixture > 32 || !Array.isArray(data.players)
            || !Array.isArray(data.fixtures) || typeof data.teamName !== 'string') return null;
        const team = season.teams.find(item => item.id === data.teamId);
        if (!team || team.name !== data.teamName) return null;
        const publicPlayers = new Map(team.players.map(player => [id(player.id), player.name]));
        const roster = data.players.map(player => ({ id: id(player.id), name: player.name }));
        if (roster.length !== publicPlayers.size || new Set(roster.map(player => player.id)).size !== roster.length
            || roster.some(player => !publicPlayers.has(player.id) || publicPlayers.get(player.id) !== player.name)) return null;
        const publicFixtures = new Map(season.fixtures
            .filter(fixture => [fixture.homeTeamId, fixture.awayTeamId].includes(team.id))
            .map(fixture => [fixture.id, fixture]));
        const seen = new Set();
        const fixtures = data.fixtures.map(fixture => {
            const known = publicFixtures.get(fixture.id);
            const opponent = season.teams.find(item => item.id === (known?.homeTeamId === team.id ? known.awayTeamId : known?.homeTeamId));
            if (!uuid(fixture.id) || seen.has(fixture.id) || !known || !opponent || fixture.round !== known.round
                || fixture.opponentName !== opponent.name || fixture.court !== known.court || typeof fixture.editable !== 'boolean'
                || !Number.isFinite(Date.parse(fixture.startsAt)) || Date.parse(fixture.startsAt) !== Date.parse(known.startsAt)
                || !Number.isInteger(fixture.revision) || fixture.revision < 0 || (fixture.revision === 0) !== (fixture.pairs === null)) {
                throw new Error('Could not verify an exact league fixture.');
            }
            seen.add(fixture.id);
            return {
                id: fixture.id, round: fixture.round, startsAt: fixture.startsAt, court: fixture.court, opponentName: opponent.name,
                editable: fixture.editable, revision: fixture.revision,
                pairs: fixture.pairs === null ? null : reviewCaptainPairs(fixture.pairs, roster, data.gamesPerFixture),
            };
        });
        if (fixtures.length !== publicFixtures.size) return null;
        return { eventId: id(data.eventId), teamId: team.id, teamName: team.name, gamesPerFixture: data.gamesPerFixture, roster, fixtures };
    } catch {
        return null;
    }
}

export async function saveCaptainLineup(client, captain, fixture, candidate, actorId, signal) {
    const pairs = reviewCaptainPairs(candidate, captain.roster, captain.gamesPerFixture);
    if (!fixture.editable) throw new Error('This fixture is closed for captain line-ups.');
    await verifyActor(client, actorId, signal);
    const { data, error } = await client.rpc('save_my_native_team_league_lineup', {
        p_event: captain.eventId, p_fixture: fixture.id, p_expected_revision: fixture.revision, p_pairs: pairs,
    });
    await verifyActor(client, actorId, signal);
    if (error) {
        if (error.code === '40001') throw new Error('This line-up changed. Reload the saved line-up and review it again.');
        throw new Error(error.message || 'The line-up could not be saved.');
    }
    const samePairs = JSON.stringify(pairs) === JSON.stringify(fixture.pairs);
    const expected = samePairs ? fixture.revision : fixture.revision + 1;
    if (id(data?.eventId) !== captain.eventId || data.teamId !== captain.teamId || data.fixtureId !== fixture.id
        || data.revision !== expected || JSON.stringify(data.pairs) !== JSON.stringify(pairs)) {
        throw new Error('The saved line-up could not be verified. Reload it before retrying.');
    }
    return { ...fixture, revision: data.revision, pairs };
}
