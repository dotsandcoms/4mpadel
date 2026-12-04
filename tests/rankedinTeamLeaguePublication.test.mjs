import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchArchivePage, pilotTargets } from '../scripts/lib/rankedin-history-worker.mjs';
import { kitKatCompetitionPath, kitKatCompetitionTab, readKitKatCalendarSeason, readKitKatSeason } from '../src/utils/kitKatLeagueData.js';
import { teamLeagueFixture } from './fixtures/teamLeagueSeason.mjs';

const [task] = pilotTargets('team-league-publication:940:12616');
const matches = fixture => fixture.boards.matchesSectionModel.rounds.flatMap(round => round.matches);
const game = fixture => fixture.details[matches(fixture)[0].matchId][0].matches.matches[0];

test('the released team archive captures all public fixtures and precise score fields in one edition', async () => {
    const fixture = teamLeagueFixture();
    const result = await fetchArchivePage(task, fixture.source);
    assert.equal(result.state, 'done');
    assert.equal(result.records.length, 1);
    assert.equal(result.records[0].key, 'published-team-league:940:12616');
    const { publication } = result.records[0].data;
    assert.equal(publication.teams.length, 8);
    assert.equal(publication.board.Standings.ScoresViewModels[0].ParticipantId, '300');
    assert.equal(publication.board.Standings.ScoresViewModels[7].MatchPoints, 0);
    assert.equal(publication.board.MatchesSectionModel.Rounds.length, 7);
    assert.equal(Object.values(publication.games).flat().length, 112);
    const score = Object.values(publication.games)[0][0].MatchResult.Score;
    assert.deepEqual(score.DetailedScoring, [{ FirstParticipantScore: 6, SecondParticipantScore: 4 }]);
    assert.equal(score.SecondParticipantScore, 0);
    assert.doesNotMatch(JSON.stringify(publication), /address|billing|@|fixture-0\//i);
    assert.equal(fixture.calls.filter(([route]) => route.includes('TeamsMatches')).length, 28);

    const receipt = { source: 'archive', ...publication };
    const use = data => readKitKatSeason({ rpc: async (_name, args) => {
        assert.deepEqual(args, { p_league: 940, p_pool: 12616 });
        return { data };
    } });
    assert.equal(await use(receipt), receipt);
    assert.equal(await use({ ...receipt, poolId: '9999' }), null);
    assert.equal(await use({ ...receipt, games: {} }), null);
});

test('only the exact public imported KitKat league can link to its archived pool', async () => {
    const result = await fetchArchivePage(task, teamLeagueFixture().source);
    const archive = { source: 'archive', ...result.records[0].data.publication };
    const url = 'https://www.rankedin.com/en/teamleague/940/kit-kat-elite-padel-league';
    const event = { id: 365, is_manual: false, is_league: true, is_visible: true, event_status: 'active', rankedin_id: '940', rankedin_url: url };
    const calls = [];
    const client = { rpc: async (name, args) => { calls.push([name, args]); return { data: archive }; } };
    assert.equal(await readKitKatCalendarSeason(client, event), archive);
    assert.equal(await readKitKatCalendarSeason(client, { ...event, rankedin_id: null, rankedin_url: `${url}?pool=12616` }), archive);
    for (const fields of [
        { is_manual: true }, { is_league: false }, { is_visible: false }, { event_status: 'cancelled' },
        { registration_access: 'code' }, { sanction_status: 'pending' }, { rankedin_id: '941' },
        { rankedin_url: null }, { rankedin_url: url.replace('/teamleague/', '/tournament/') },
        { rankedin_url: url.replace('/940/', '/9400/') }, { rankedin_url: url.replace('rankedin.com', 'rankedin.com.invalid') },
        { rankedin_url: `${url}?pool=12617` }, { rankedin_url: `${url}?pool=12616&Pool=12616` },
    ]) assert.equal(await readKitKatCalendarSeason(client, { ...event, ...fields }), null);
    assert.deepEqual(calls, Array(2).fill(['get_public_team_league_season', { p_league: 940, p_pool: 12616 }]));
    assert.equal(await readKitKatCalendarSeason({ rpc: async () => ({ error: { code: 'PGRST202' } }) }, event), null);
    assert.equal(kitKatCompetitionPath('results'), '/tournaments/kit-kat-league?tab=standings');
    assert.equal(kitKatCompetitionPath('overview'), null);
    assert.equal(kitKatCompetitionTab('fixtures'), 'fixtures');
    assert.equal(kitKatCompetitionTab('wrong'), 'teams');
});

for (const [name, modify, issue] of [
    ['unpublished pools', data => { data.catalogue.arePoolsPublished = undefined; }, 'unavailable'],
    ['an unlinked standing', data => { data.boards.standings.scoresViewModels[0].participantUrl = '/en/team/different/1414'; }, 'incomplete_board'],
    ['an unpublished team fixture', data => { matches(data)[2].showResults = false; }, 'incomplete_board'],
    ['a cross-league child', data => { data.details[matches(data)[0].matchId][0].matches.eventId = 941; }, 'incomplete_games'],
    ['a hidden individual score', data => { game(data).showResult = false; }, 'incomplete_games'],
    ['a cross-team substitution', data => { game(data).challenger.player1Url = data.teams[1].Players[0].Url; }, 'incomplete_games'],
    ['a duplicate game id', data => { data.details[matches(data)[0].matchId][0].matches.matches[1].id = game(data).id; }, 'incomplete_games'],
]) {
    test('rejects ' + name + ' without emitting a partial edition', async () => {
        const fixture = teamLeagueFixture();
        modify(fixture);
        const result = await fetchArchivePage(task, fixture.source);
        assert.equal(result.state, 'gap');
        assert.equal(result.issue, 'league_publication_' + issue);
        assert.deepEqual(result.records, []);
    });
}

test('a completed cross-check rejects a changed public board', async () => {
    const fixture = teamLeagueFixture();
    const original = fixture.source.get;
    fixture.source.get = (route, params) => {
        if (route.includes('Standings') && fixture.calls.some(call => call[0] === route)) {
            fixture.boards.standings.scoresViewModels[0].matchPoints++;
        }
        return original(route, params);
    };
    assert.equal((await fetchArchivePage(task, fixture.source)).issue, 'league_publication_changed_during_capture');
    assert.throws(() => pilotTargets('team-league-publication:940:12617'));
    assert.throws(() => pilotTargets('team-league-publication:940:12616:unknown'));
});
