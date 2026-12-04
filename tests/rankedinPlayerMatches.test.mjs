import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRankedinPlayerMatches } from '../src/utils/rankedinPlayerMatches.js';

const player = 'R000000019';
const apiBase = 'https://api.rankedin.com/v1';
const tournament = (id, date = '2025-10-18') => ({
    id, event_name: `Tournament ${id}`, start_date: date, providerType: 4,
    providerUrl: `https://www.rankedin.com/en/tournament/${id}/open`,
});
const linked = (id, provider) => ({ id: String(id), rankedin_id: String(provider), is_visible: true, is_league: false });
const challenged = { Id: 102, Name: 'Away', Player1Id: 440, Player2Name: 'Exact player', Player2Id: '197' };
const fixture = (id, fields = {}) => ({
    Id: id, Date: '2025-10-18T15:00:00', Challenger: { Id: 101, Name: 'Home', Player1Id: 99 }, Challenged: challenged,
    MatchResult: { IsPlayed: true, WinnerParticipantId: 102, Score: {
        DetailedScoring: [{ FirstParticipantScore: 4, SecondParticipantScore: 6 }, { FirstParticipantScore: 2, SecondParticipantScore: 6 }],
    } }, ...fields,
});
const receipt = (id, provider, payload) => ({
    source: 'archive', section: 'matches', eventId: id, providerId: String(provider), stale: false, payload,
});
const placeholder = { Info: { EventName: 'EventName' } };
const cachedMatch = { Info: { EventName: 'Saved match', Date: '2025-10-19' }, Score: { Score: [{ Score1: 6, Score2: 1 }] } };
const localPlayerId = '9007199254740993';
const pastEvent = (providerId, kind = 'tournament') => ({ providerId, kind, name: `Past ${kind} ${providerId}`,
    startDate: '2025-10-18', endDate: null });
const participation = events => ({
    source: 'archive', coverage: 'complete-provider-feed', playerId: localPlayerId, rankedinId: player, providerPlayerId: '197',
    snapshotId: '01234567-0123-4123-8123-0123456789ab', projectionId: '0'.repeat(32), updatedAt: '2025-10-20T12:34:56Z',
    total: events.length, events,
});

function setup({ direct = [placeholder], events = [], calendars = [], receipts = {}, replies = {}, cache = null, handovers = { data: {} },
    header = { PlayerId: 197, RankedinId: player }, calendarError = null, archivePage = null } = {}) {
    const calls = { calendar: [], rpc: [], live: [], playerFeed: [], participation: 0 };
    const client = {
        from(table) {
            if (table === 'player_matches') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: cache }) }) }) };
            assert.equal(table, 'calendar');
            return { select: () => ({ or: async filter => {
                calls.calendar.push(filter);
                if (calendarError) throw calendarError;
                return { data: calendars };
            } }) };
        },
        async rpc(name, args) {
            calls.rpc.push([name, args]);
            if (name === 'get_public_player_rankedin_participation') return { data: archivePage };
            if (['get_public_event_competition_handovers', 'get_public_event_competition_handover'].includes(name)) return handovers;
            assert.equal(name, 'get_rankedin_event_publication');
            return receipts[args.p_event] ?? { data: null, error: { code: 'PGRST202' } };
        },
    };
    const load = (options = {}) => loadRankedinPlayerMatches({
        client, apiBase, rankedinId: player, history: true, take: 20, getAnonymousToken: async () => '',
        async getPlayerEvents(id) { assert.equal(id, player); calls.participation++; return events; },
        async fetchWithCache(url) {
            if (url.includes('playerprofileinfoasync')) { calls.playerFeed.push(url); return { Id: 197, Header: header }; }
            if (url.includes('GetPlayerMatchesAsync')) {
                calls.playerFeed.push(url);
                if (direct instanceof Error) throw direct;
                return { Payload: direct };
            }
            const parsed = new URL(url);
            const id = parsed.searchParams.get('Id') ?? parsed.searchParams.get('tournamentId');
            calls.live.push([id, parsed.pathname]);
            if (!(id in replies)) throw new Error('Live tournament results are offline');
            return replies[id];
        },
        ...options,
    });
    return { load, calls };
}

test('website history reads an exact completed tournament archive after the player feed fails', async () => {
    const event = tournament('75314');
    const other = tournament('80991');
    const matches = [fixture(2001), fixture(2002, { ShowResult: false }),
        fixture(2003, { MatchResult: { IsPlayed: false } }), fixture(2004, { Cancellation: true }),
        fixture(2005, { Challenged: { ...challenged, Player2Id: 198 } }),
        fixture(2006, { Challenger: { Player1Id: 197 } })];
    const { load, calls } = setup({ direct: new Error('Player matches unavailable'), events: [event, other],
        calendars: [{ ...linked(201, event.id), rankedin_id: null, rankedin_url: event.providerUrl },
            { ...linked(202, event.id), rankedin_url: 'https://www.rankedin.com/en/tournament/55555' },
            { ...linked(203, event.id), is_league: true },
            { ...linked(204, `${event.id}0`) },
            { ...linked(205, event.id), registration_access: 'private' }, linked(301, other.id)],
        receipts: { 201: { data: receipt(201, event.id, matches) } },
    });
    const [result, ...extra] = await load();
    assert.deepEqual(extra, []);
    assert.equal(result.ChallengeId, '2001');
    assert.equal(result.Info.TournamentId, event.id);
    assert.equal(result.Info.Challenged1.Name, 'Exact player');
    assert.equal(result.Info.IsWinner, true);
    assert.deepEqual(result.Score, { Score: [{ Score1: 4, Score2: 6 }, { Score1: 2, Score2: 6 }], IsSummary: false });
    assert.deepEqual(calls.live.map(([id]) => id), [other.id]);
    assert.equal(calls.calendar.length, 1);
    assert.match(calls.calendar[0], /rankedin_id\.in\.\(75314,80991\)/);
    assert.deepEqual(calls.rpc.map(([, args]) => args), [
        { p_provider_ids: [event.id, other.id] },
        { p_event: '201', p_rankedin_id: event.id, p_section: 'matches' },
        { p_event: '301', p_rankedin_id: other.id, p_section: 'matches' },
    ]);
});

test('verified archived participation and scores load the exact local player without a RankedIn call', async () => {
    const event = { ...pastEvent('75314'), calendarId: '201' };
    const h = setup({ archivePage: participation([event]),
        receipts: { 201: { data: receipt(201, event.providerId, [fixture('2001'), fixture('2002', { ShowResult: false })]) } },
    });
    const results = await h.load({ localPlayerId });
    assert.deepEqual(results.map(match => match.ChallengeId), ['2001']);
    assert.deepEqual(h.calls.playerFeed, []);
    assert.deepEqual(h.calls.live, []);
    assert.deepEqual(h.calls.calendar, []);
    assert.equal(h.calls.participation, 0);
    assert.deepEqual(h.calls.rpc[0], ['get_public_player_rankedin_participation', {
        p_player_id: localPlayerId, p_rankedin_id: player, p_offset: 0, p_limit: 100,
    }]);
});

test('an uncovered event can use known provider results while archive scores survive the other outage', async () => {
    const archived = pastEvent('75314');
    const league = pastEvent('75314', 'teamleague');
    const uncovered = pastEvent('75316');
    const h = setup({ archivePage: participation([archived, league, uncovered]), calendars: [linked(201, archived.providerId)],
        receipts: { 201: { data: receipt(201, archived.providerId, [fixture('2001')]) } },
        direct: new Error('Provider player feed offline'), replies: { '75316': { Matches: [fixture('2002')] } },
    });
    const results = await h.load({ localPlayerId });
    assert.deepEqual(results.map(match => match.ChallengeId), ['2001', '2002']);
    assert.equal(h.calls.playerFeed.length, 1);
    assert.match(h.calls.playerFeed[0], /GetPlayerMatchesAsync\?playerid=197&/);
    assert.deepEqual(h.calls.live.map(([id]) => id), ['75316']);
    assert.equal(h.calls.participation, 0);
});

test('a verified empty archive suppresses provider discovery, while misbound evidence uses the existing path', async () => {
    const empty = setup({ archivePage: participation([]) });
    assert.deepEqual(await empty.load({ localPlayerId }), []);
    assert.deepEqual(empty.calls.playerFeed, []);
    assert.equal(empty.calls.participation, 0);

    const wrong = setup({ archivePage: { ...participation([]), playerId: '9007199254740992' },
        events: [tournament('75314')], replies: { '75314': { Matches: [fixture('2001')] } } });
    assert.deepEqual((await wrong.load({ localPlayerId })).map(match => match.ChallengeId), ['2001']);
    assert.equal(wrong.calls.participation, 1);
});

test('absence of verified archive evidence preserves the direct provider and event fallback paths', async () => {
    const event = tournament('75318');
    const payload = [{ Matches: { Matches: [fixture(2001)] } }];
    for (const settings of [
        { calendarError: new Error('Calendar offline') },
        { calendars: [linked(201, event.id), linked(202, event.id)] },
        { calendars: [linked(201, event.id)], receipts: { 201: { data: receipt(999, event.id, [fixture(2000)]) } } },
        { calendars: [linked(201, event.id)], receipts: { 201: { data: receipt(201, '75319', [fixture(2000)]) } } },
        { calendars: [linked(201, event.id)], receipts: { 201: { data: { ...receipt(201, event.id, [fixture(2000)]), stale: true } } } },
        { calendars: [linked(201, event.id)], header: { PlayerId: 197, RankedinId: 'R000000020' } },
        { calendars: [linked(201, event.id)] },
    ]) {
        const { load, calls } = setup({ events: [event], replies: { [event.id]: payload }, ...settings });
        assert.deepEqual((await load()).map(match => match.ChallengeId), ['2001']);
        assert.deepEqual(calls.live.map(([id]) => id), [event.id]);
    }
    const direct = setup({ direct: [cachedMatch] });
    assert.deepEqual(await direct.load(), [cachedMatch]);
    assert.equal(direct.calls.participation, 0);
});

test('known handovers and unavailable handover verification remove the old tournament before fetching archives or live results', async () => {
    const moved = tournament('68674');
    const unavailable = tournament('87901');
    const teamLeague = { ...moved, providerType: 3, event_name: 'North vs South team league', providerUrl: '/en/teamleague/68674/teams' };
    const { load, calls } = setup({ events: [moved, teamLeague, unavailable], calendars: [linked(201, moved.id)],
        handovers: { data: { [moved.id]: { status: 'moved', eventId: '201', slug: null }, [unavailable.id]: { status: 'unavailable' } } },
        replies: { [moved.id]: { Matches: [fixture(2001)] } },
    });
    const results = await load();
    assert.deepEqual(results.map(match => match.Info.EventName), [teamLeague.event_name]);
    assert.deepEqual(calls.calendar, []);
    assert.deepEqual(calls.live, [[moved.id, '/v1/tournament/GetTournamentTeamsMatchesAsync']]);
    assert.deepEqual(calls.rpc.map(([name]) => name), ['get_public_event_competition_handovers']);

    const unknown = setup({ events: [moved], handovers: { data: null, error: { code: 'NETWORK' } } });
    assert.deepEqual(await unknown.load(), []);
    assert.deepEqual(unknown.calls.live, []);
    const preMigration = setup({ events: [moved], handovers: { data: null, error: { code: 'PGRST202' } },
        replies: { [moved.id]: { Matches: [fixture(2001)] } } });
    assert.equal((await preMigration.load()).length, 1);
});

test('the last available shared cache survives failures and fresh reads stay on their existing path', async () => {
    const stale = setup({ cache: { past_matches: [cachedMatch], updated_at: '2025-10-19T18:30:00Z' },
        events: [tournament('75314')], direct: new Error('Player match feed unavailable') });
    assert.deepEqual(await stale.load(), [cachedMatch]);
    const fresh = setup({ cache: { past_matches: [cachedMatch], past_matches_updated_at: new Date().toISOString() },
        direct: new Error('Player match feed unavailable') });
    assert.deepEqual(await fresh.load(), [cachedMatch]);
    assert.equal(fresh.calls.participation, 0);
    assert.deepEqual(fresh.calls.rpc, []);
});
