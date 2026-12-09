import assert from 'node:assert/strict';
import test from 'node:test';
import { isKitKatCalendarEvent, kitKatCompetitionPath, readKitKatCalendarSeason, readKitKatSeason } from '../src/utils/kitKatLeagueData.js';
import { kitKatCalendarEvent, kitKatLeaguePublication } from './fixtures/kitKatLeaguePublication.mjs';

test('Kit Kat only serves the exact complete archived season', async () => {
    const archive = kitKatLeaguePublication();
    const client = (data, error) => ({
        async rpc(name, params) {
            assert.equal(name, 'get_public_team_league_season');
            assert.deepEqual(params, { p_league: 940, p_pool: 12616 });
            return { data, error };
        },
    });
    assert.equal(await readKitKatSeason(client(archive)), archive);
    const firstFixture = archive.board.MatchesSectionModel.Rounds[0].Matches[0];
    const firstGame = archive.games[firstFixture.MatchId][0];
    const incomplete = [
        { ...archive, poolId: '12617' },
        { ...archive, coverage: 'incomplete' },
        { ...archive, teams: archive.teams.slice(1) },
        { ...archive, games: { ...archive.games, [firstFixture.MatchId]: [firstGame] } },
        { ...archive, games: { ...archive.games, [firstFixture.MatchId]: Array(4).fill(firstGame) } },
    ];
    for (const payload of incomplete) assert.equal(await readKitKatSeason(client(payload)), null);
    assert.equal(await readKitKatSeason(client(archive, { code: 'PGRST202' })), null);
});

test('Calendar archive routing checks the exact league, pool and public event', async () => {
    const invalid = [
        { is_manual: true }, { is_league: false }, { is_visible: false }, { is_weekly: true },
        { sanction_status: 'pending' }, { event_status: 'cancelled' },
        { cancelled_at: '2026-01-01T00:00:00Z' }, { registration_access: 'code' }, { rankedin_id: '941' },
        { rankedin_url: 'https://www.rankedin.com/en/teamleague/940/other?pool=12617' },
        { rankedin_url: 'https://www.rankedin.com/en/teamleague/940/other?pool=12616&pool=12616' },
        { rankedin_url: 'https://www.rankedin.com/en/tournament/940/other?pool=12616' },
        { rankedin_url: 'https://rankedin.example/en/teamleague/940/other?pool=12616' },
    ];
    const archive = kitKatLeaguePublication();
    let calls = 0;
    const client = { async rpc() { calls++; return { data: archive }; } };
    assert.equal(isKitKatCalendarEvent(kitKatCalendarEvent), true);
    assert.equal(await readKitKatCalendarSeason(client, kitKatCalendarEvent), archive);
    for (const patch of invalid) assert.equal(await readKitKatCalendarSeason(client, { ...kitKatCalendarEvent, ...patch }), null);
    assert.equal(calls, 1);
    assert.equal(kitKatCompetitionPath('Players'), '/tournaments/kit-kat-league?tab=teams');
    assert.equal(kitKatCompetitionPath('draws'), '/tournaments/kit-kat-league?tab=fixtures');
    assert.equal(kitKatCompetitionPath('results'), '/tournaments/kit-kat-league?tab=standings');
    assert.equal(kitKatCompetitionPath('overview'), null);
});
