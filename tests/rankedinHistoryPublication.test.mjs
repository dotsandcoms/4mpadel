import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchArchivePage, pilotTargets, previewArchive, syncArchive } from '../scripts/lib/rankedin-history-worker.mjs';

const [task] = pilotTargets('publication:75314');
const privateValue = 'private-data-do-not-publish';
const played = {
    IsPlayed: true,
    HasScore: true,
    Score: { IsFirstParticipantWinner: true, FirstParticipantScore: 2, SecondParticipantScore: 0,
        DetailedScoring: [{ FirstParticipantScore: 6, SecondParticipantScore: 0, Notes: privateValue }],
        Comment: privateValue },
};
const player = { Name: 'Fixture Player', PlayerUrl: '/en/player/R000000123/profile?secret=' + privateValue, Email: privateValue };
const cell = { MatchId: 112, Round: 1, MatchOrder: 0, MatchResults: played, ChallengerParticipant: { FirstPlayer: player },
    Court: 'Court 1', Date: '2026-10-10T14:00:00', AdminNotes: privateValue };
const hiddenCell = { ShowResult: false, ShouldShowSchedule: false, MatchCell: { ...cell, MatchId: 199 } };
const knockout = { BaseType: 'Elimination', Elimination: { DrawData: [[null, { MatchCell: cell }, hiddenCell]], ExportToken: privateValue } };
const group = { BaseType: 'RoundRobin', RoundRobin: { Name: 'Pool 1', Pool: [[null, { MatchCell: cell }]], Standings: [{
    ParticipantId: 27, DoublesPlayer1Model: player, Standing: 1, MatchPoints: 3, Contact: privateValue,
}] } };
const standings = { TournamentId: 75314, IsFinished: true, Classes: [{ Id: 21 }, { Id: 22 }, { Id: 23 }], Rankings: [{ Id: 15809 }] };
const classes = [
    { Id: 21, Name: 'Open', IsPublished: true, TournamentDraws: [{ Id: 1, Name: 'Main and plates', Stage: 0, Strength: 0, AdminLink: privateValue }] },
    { Id: 22, Name: 'Ladies', IsPublished: true, TournamentDraws: [{ Id: 2, Name: 'Pool', Stage: 1, Strength: 0 }] },
    { Id: 23, Name: 'Draft', IsPublished: false, ShowDraws: true, TournamentDraws: [{ Id: 3, Stage: 0, Strength: 0 }] },
];
const matches = { TournamentId: 75314, AreMatchesPublished: true, Matches: [
    { Id: 112, TournamentClassName: 'Open', Date: '2026-10-10T14:00:00', MatchResult: played, Challenger: { Name: player.Name, Email: privateValue } },
    { Id: 113, TournamentClassId: 22, TournamentClassName: 'Ladies', MatchResult: played },
    { Id: 114, TournamentClassId: 23, TournamentClassName: 'Open', MatchResult: played, Challenger: { Name: privateValue } },
    { Id: 115, TournamentClassId: 21, ShowResult: false, MatchResult: played, Challenger: { Name: privateValue } },
    { Id: 116, TournamentClassId: 21, Cancellation: { Reason: privateValue }, MatchResult: { IsFirstParticipantWinner: true } },
] };

const rosterPayload = {
    Participants: [
        { Participant: { TournamentPlayerId: 171, FirstPlayer: { ...player, CountryShort: 'za' }, SecondPlayer: { Name: 'Pair Partner' },
            DoublesPaidSum: 999, SignInDate: privateValue } },
        { Participant: { TournamentPlayerId: 172, FirstPlayer: { Name: 'Archived Solo', RankedinId: 'R000000124' },
            SecondPlayer: null, ParticipantsCount: 1 } },
        { Participant: { TournamentPlayerId: 173, HasCancelation: true, FirstPlayer: { Name: privateValue } } },
    ],
    Teams: [],
};

function fixture(change = (route, args, payload) => payload) {
    const calls = [];
    const source = { async get(route, args) {
        calls.push([route, args]);
        let payload;
        if (route.endsWith('/GetStandingsAsync')) payload = standings;
        else if (route.endsWith('/GetClassesAndDrawNamesAsync/')) payload = classes;
        else if (route.endsWith('/GetDrawsForStageAndStrengthAsync')) {
            assert.notEqual(args.tournamentClassId, '23');
            payload = args.tournamentClassId === '21' ? Array.from({ length: 8 }, () => knockout) : [group];
        } else if (route.endsWith('/GetMatchesSectionAsync')) payload = matches;
        else if (route.endsWith('/GetResultsAsync')) {
            assert.notEqual(args.classId, '23');
            payload = { TournamentId: 75314, ClassId: Number(args.classId), Data: [
                { EventParticipantId: 10, Standing: 1, Player1Name: 'Winner ' + args.classId, Player2Name: 'Partner', Email: privateValue },
                { EventParticipantId: 11, Standing: 2, Player1Name: 'Runner-up' },
            ] };
        } else if (route.endsWith('/GetPlayersTabAsync')) payload = classes.map(item => ({ Id: item.Id, Name: 'Roster ' + item.Name }));
        else if (route.endsWith('/GetPlayersForClassAsync')) {
            assert.notEqual(args.tournamentClassId, '23');
            payload = { ...rosterPayload, TournamentId: 75314, TournamentClassId: Number(args.tournamentClassId) };
        } else assert.fail('Unexpected source route ' + route);
        return change(route, args, structuredClone(payload), calls);
    } };
    return { source, calls };
}

test('the publication pilot writes one exact provider snapshot and all public bracket sections and winners', async () => {
    assert.equal(task.kind, 'tournament');
    assert.equal(task.key, 'tournament:publication:75314');
    assert.equal(pilotTargets('tournament:75314')[0].key, 'tournament:75314');
    const { source, calls } = fixture();
    const result = await fetchArchivePage(task, source);
    assert.equal(result.state, 'done');
    assert.deepEqual(result.jobs, []);
    assert.equal(result.records.length, 1);
    const { kind, key, event_key, data } = result.records[0];
    assert.deepEqual([kind, key, event_key], ['event', 'published-tournament:75314', 'tournament:75314']);
    assert.equal(data.version, 1);
    assert.equal(data.providerId, '75314');
    assert.equal(typeof data.capturedAt, 'string');
    assert.deepEqual(data.classes.map(item => item.Id), ['21', '22']);
    assert.deepEqual(data.draws.map(draw => [draw.classId, draw.stage, draw.strength, draw.payload.length]), [
        ['21', 0, 0, 8], ['22', 1, 0, 1],
    ]);
    assert.deepEqual(calls.filter(([route]) => route.endsWith('/GetResultsAsync')).map(([, args]) => args), [
        { tournamentId: '75314', classId: '21', rankingId: '15809', language: 'en' },
        { tournamentId: '75314', classId: '22', rankingId: '15809', language: 'en' },
    ]);
    assert.deepEqual(data.winners.map(item => [item.classId, item.Winner.Name, item.resultSource]), [
        ['21', 'Winner 21 & Partner', 'rankedin-standings'], ['22', 'Winner 22 & Partner', 'rankedin-standings'],
    ]);
    assert.deepEqual(data.matches.map(row => row.Id), ['112', '113', '116']);
    assert.equal(data.matches[0].MatchResult.Score.SecondParticipantScore, 0);
    assert.equal(data.matches[2].Cancellation, true);
    const capturedCells = data.draws[0].payload[0].Elimination.DrawData[0];
    assert.equal(capturedCells[0], null);
    assert.equal(capturedCells[1].MatchCell.ChallengerParticipant.FirstPlayer.RankedinId, 'R000000123');
    assert.equal(capturedCells[2].MatchCell.MatchResults, undefined);
    assert.equal(capturedCells[2].MatchCell.Court, undefined);
    assert.doesNotMatch(JSON.stringify(data), /private-data-do-not-publish|ShowDraws|PlayerUrl/);
});

test('archives ordered class rosters with pairs and evidenced solo entries using exact public IDs', async () => {
    const { source, calls } = fixture();
    const [{ data }] = (await fetchArchivePage(task, source)).records;
    assert.equal(data.rosterStatus, 'verified');
    const teams = [
        { entryId: '171', position: 1, players: [{ name: 'Fixture Player', rankedinId: 'R000000123', country: 'ZA' }, { name: 'Pair Partner' }] },
        { entryId: '172', position: 2, players: [{ name: 'Archived Solo', rankedinId: 'R000000124' }] },
    ];
    assert.deepEqual(data.roster, [
        { classId: '21', name: 'Open', teams },
        { classId: '22', name: 'Ladies', teams },
    ]);
    assert.deepEqual(calls.filter(([route]) => route.endsWith('/GetPlayersForClassAsync')).map(([, args]) => args), [
        { tournamentId: '75314', tournamentClassId: '21', language: 'en' },
        { tournamentId: '75314', tournamentClassId: '22', language: 'en' },
    ]);
    assert.doesNotMatch(JSON.stringify(data.roster), /private-data-do-not-publish|Cancelation|PlayerUrl|PaidSum|SignInDate/);
});

test('accepts the direct Teams feed and stores an explicitly complete empty class', async () => {
    const { source } = fixture((route, args, payload) => {
        if (!route.endsWith('/GetPlayersForClassAsync')) return payload;
        return args.tournamentClassId === '21' ? {
            Teams: [{ TeamId: 174, Players: [{ Name: 'Same Display Name' }, { Name: 'Same Display Name', RankedinId: 'R000000125' }] }],
        } : { Participants: [], Teams: [], TotalCount: 0 };
    });
    const [{ data }] = (await fetchArchivePage(task, source)).records;
    assert.deepEqual(data.roster, [
        { classId: '21', name: 'Open', teams: [{ entryId: '174', position: 1,
            players: [{ name: 'Same Display Name' }, { name: 'Same Display Name', rankedinId: 'R000000125' }] }] },
        { classId: '22', name: 'Ladies', teams: [] },
    ]);
});

test('accepts an empty active list when each returned team is explicitly withdrawn', async () => {
    const { source } = fixture((route, _args, payload) => route.endsWith('/GetPlayersForClassAsync')
        ? { Teams: [{ HasCancelation: true }] } : payload);
    const [{ data }] = (await fetchArchivePage(task, source)).records;
    assert.equal(data.rosterStatus, 'verified');
    assert.deepEqual(data.roster.map(item => item.teams), [[], []]);
});

const rosterFailures = [
    ['missing exact published class', 'GetPlayersTabAsync', response => response.filter(item => item.Id !== 22)],
    ['repeated class identity', 'GetPlayersTabAsync', response => [...response, response[0]]],
    ['undocumented empty feed', 'GetPlayersForClassAsync', () => ({ Participants: [], Teams: [] })],
    ['partially paged class', 'GetPlayersForClassAsync', response => ({ ...response, TotalCount: 10 })],
    ['wrong class scope', 'GetPlayersForClassAsync', response => ({ ...response, TournamentClassId: 110 })],
    ['provider withholds roster', 'GetPlayersForClassAsync', response => ({ ...response, AreParticipantsPublished: false })],
    ['unverified missing partner', 'GetPlayersForClassAsync', () => ({
        Teams: [{ TeamId: 1, FirstPlayer: { Name: 'Incomplete doubles' }, ParticipantsCount: 2 }],
    })],
    ['no evidence for an empty partner field', 'GetPlayersForClassAsync', () => ({
        Teams: [{ TeamId: 1, FirstPlayer: { Name: 'Incomplete team' }, SecondPlayer: {} }],
    })],
    ['a second player misplaced in a solo record', 'GetPlayersForClassAsync', () => ({
        Teams: [{ TeamId: 1, FirstPlayer: { Name: 'First' }, SecondPlayer: { Name: 'Second' }, ParticipantsCount: 1 }],
    })],
    ['two conflicting roster feeds', 'GetPlayersForClassAsync', response => ({ ...response, Teams: [
        { TeamId: 1, FirstPlayer: { Name: 'Other division' }, SecondPlayer: null },
    ] })],
    ['an entry appears twice', 'GetPlayersForClassAsync', response => ({
        ...response, Participants: [...response.Participants, response.Participants[0]],
    })],
];

for (const [scenario, suffix, mutate] of rosterFailures) {
    test('keeps the historical draw available for ' + scenario, async () => {
        const { source } = fixture((route, _args, payload) => route.endsWith(suffix) ? mutate(payload) : payload);
        const [{ data }] = (await fetchArchivePage(task, source)).records;
        assert.equal(data.rosterStatus, 'unavailable');
        assert.equal(Object.hasOwn(data, 'roster'), false);
        assert.equal(data.draws.length, 2);
        assert.equal(data.matches.length, 3);
    });
}

test('a publication dry run visits the source while the archive remains write-free', async () => {
    const { source } = fixture();
    const report = await previewArchive(undefined, [task], { source });
    assert.equal(report.dry_run, true);
    assert.equal(report.found.event, 1);
    assert.deepEqual(report.issues, {});
});

test('captures only active awards from the exact published SAPA ranking and retains zero and shared positions', async () => {
    const award = points => ({ RankingId: 15809, Points: points, IsActive: true, InternalNotes: privateValue });
    const { source, calls } = fixture((route, _args, payload) => {
        if (route.endsWith('/GetStandingsAsync')) return { ...payload, Rankings: [{ Id: 111 }, { Id: 15809 }] };
        if (!route.endsWith('/GetResultsAsync')) return payload;
        payload.Data[0].RankingPoint = award('0');
        payload.Data[1].RankingPoint = { ...award(3200), RankingId: 111 };
        payload.Data.push(
            { EventParticipantId: 12, Standing: 3, StandingRangeTo: 4, Player1Name: ' Player Three ', Player2Name: ' BYE ', RankingPoint: award(30.5) },
            { EventParticipantId: 13, Standing: 5, Player1Name: 'Inactive', RankingPoint: { ...award(4), IsActive: false } },
            { EventParticipantId: 14, Standing: 6, Player1Name: 'Negative', RankingPoint: award(-1) },
            { EventParticipantId: 15, Standing: 7, Player1Name: 'Pending', RankingPoint: award(5) },
            { EventParticipantId: 16, Standing: 8, Player1Name: 'Invalid award', RankingPoint: award(true) },
        );
        return payload;
    });
    const [{ data }] = (await fetchArchivePage(task, source)).records;
    assert.equal(data.pointsStatus, 'verified');
    assert.equal(data.rankingAwardEvidenceStatus, 'unavailable');
    assert.equal(Object.hasOwn(data, 'rankingAwardEvidence'), false);
    assert.deepEqual(data.points, { rankingId: 15809, divisions: [
        { name: 'Open', rows: [
            { position: '1', points: 0, players: ['Winner 21', 'Partner'] },
            { position: '3-4', points: 30.5, players: ['Player Three'] },
        ] },
        { name: 'Ladies', rows: [
            { position: '1', points: 0, players: ['Winner 22', 'Partner'] },
            { position: '3-4', points: 30.5, players: ['Player Three'] },
        ] },
    ] });
    assert.deepEqual(calls.filter(([route]) => route.endsWith('/GetResultsAsync')).map(([, args]) => args.rankingId), ['15809', '15809']);
    assert.doesNotMatch(JSON.stringify(data.points), /private-data-do-not-publish|Inactive|Negative|Pending/);
});

function awardEvidenceFixture(change = (route, args, payload) => payload) {
    return fixture((route, args, payload) => {
        if (route.endsWith('/GetResultsAsync')) {
            const men = args.classId === '21';
            payload.MatchType = men ? 3 : 4;
            payload.AgeGroup = men ? 82 : 83;
            payload.Data[0] = { ...payload.Data[0], EventParticipantId: '9007199254740993', StandingRangeTo: 0,
                Player1ParticipantId: '9007199254741111', Player2ParticipantId: 12,
                Player1Url: '/en/player/R000000101/official-same-row', Player2Url: null };
            payload.Data[1] = { ...payload.Data[1], StandingRangeTo: '4', Player2Name: 'Other Partner',
                Player1ParticipantId: 13, Player2ParticipantId: '14',
                Player1Url: 'https://www.rankedin.com/en/player/R000000103/official-same-row',
                Player2Url: 'https://other.invalid/en/player/R000000999/spoof' };
            payload.Data = payload.Data.map((row, index) => ({ ...row, RankingPoint: {
                RankingId: '15809', IsActive: true, Points: index ? 30.5 : '0',
                MatchTypeId: String(payload.MatchType), AgeGroup: payload.AgeGroup,
                EventParticipantId: row.EventParticipantId, Standing: String(row.Standing),
            } }));
        } else if (route.endsWith('/GetPlayersForClassAsync')) {
            payload.Participants = [
                { Participant: { EventParticipantId: '1000',
                    FirstPlayer: { Name: 'Differently spelled partner', Id: '12',
                        ParticipantId: 777, RankedinId: args.tournamentClassId === '21' ? 'R000000102' : 'R000000122' },
                    SecondPlayer: { Name: 'Unrelated display spelling', Id: '9007199254741111', RankedinId: 'R000000101' },
                } },
                { Participant: { EventParticipantId: '9007199254740993',
                    FirstPlayer: { Id: 10100, Name: 'Winner ' + args.tournamentClassId, RankedinId: 'R000000199' },
                    SecondPlayer: { Id: 10101, Name: 'Partner', RankedinId: 'R000000198' },
                } },
            ];
        }
        return change(route, args, payload);
    });
}

test('archives exact official row IDs and two slot IDs using only verified same-class roster pairs', async () => {
    const { source } = awardEvidenceFixture();
    const [{ data }] = (await fetchArchivePage(task, source)).records;
    assert.equal(data.pointsStatus, 'verified');
    assert.equal(data.rankingAwardEvidenceStatus, 'verified');
    assert.deepEqual(data.rankingAwardEvidence, { version: 1, identityReviewContextVersion: 1, rankingId: 15809, providerId: '75314', divisions: [
        { classId: '21', entryType: 'doubles', category: 'men', sourceScope: { matchType: 3, ageGroup: 82 }, rows: [
            { entryId: '9007199254740993', position: '1', points: 0, providerIds: ['R000000101', 'R000000102'],
                providerParticipantIds: ['9007199254741111', '12'], archivedNames: ['Winner 21', 'Partner'] },
            { entryId: '11', position: '2-4', points: 30.5, providerIds: ['R000000103', null],
                providerParticipantIds: ['13', '14'], archivedNames: ['Runner-up', 'Other Partner'] },
        ] },
        { classId: '22', entryType: 'doubles', category: 'women', sourceScope: { matchType: 4, ageGroup: 83 }, rows: [
            { entryId: '9007199254740993', position: '1', points: 0, providerIds: ['R000000101', 'R000000122'],
                providerParticipantIds: ['9007199254741111', '12'], archivedNames: ['Winner 22', 'Partner'] },
            { entryId: '11', position: '2-4', points: 30.5, providerIds: ['R000000103', null],
                providerParticipantIds: ['13', '14'], archivedNames: ['Runner-up', 'Other Partner'] },
        ] },
    ] });
    assert.doesNotMatch(JSON.stringify(data.rankingAwardEvidence), /Differently spelled|Unrelated display|R00000019[89]|R000000999|official-same-row/);
    assert.doesNotMatch(JSON.stringify(data.points), /R00000010/);
});

test('retains unresolved slots and distinguishes an explicit other scope from an unknown scope', async () => {
    const { source } = awardEvidenceFixture((route, args, payload) => {
        if (route.endsWith('/GetPlayersForClassAsync')) return { ...payload, AreParticipantsPublished: false };
        if (!route.endsWith('/GetResultsAsync')) return payload;
        if (args.classId === '22') {
            delete payload.AgeGroup;
            for (const row of payload.Data) delete row.RankingPoint.AgeGroup;
        } else {
            payload.AgeGroup = 2;
            for (const row of payload.Data) row.RankingPoint.AgeGroup = 2;
        }
        return payload;
    });
    const [{ data }] = (await fetchArchivePage(task, source)).records;
    assert.equal(data.rosterStatus, 'unavailable');
    assert.equal(data.rankingAwardEvidenceStatus, 'verified');
    const [other, unknown] = data.rankingAwardEvidence.divisions;
    assert.equal(other.category, 'other');
    assert.deepEqual(other.sourceScope, { matchType: 3, ageGroup: 2 });
    assert.equal(unknown.category, null);
    assert.equal(Object.hasOwn(unknown, 'sourceScope'), false);
    assert.deepEqual(other.rows[0].providerIds, ['R000000101', null]);
    assert.deepEqual(unknown.rows[0].providerIds, ['R000000101', null]);
});

test('retains exact awards with unknown entry type when only a partner display name is available', async () => {
    const { source } = awardEvidenceFixture((route, args, payload) => {
        if (!route.endsWith('/GetResultsAsync') || args.classId !== '21') return payload;
        delete payload.Data[0].Player2ParticipantId;
        return payload;
    });
    const [{ data }] = (await fetchArchivePage(task, source)).records;
    assert.equal(data.rankingAwardEvidenceStatus, 'verified');
    assert.equal(data.rankingAwardEvidence.divisions[0].entryType, 'unknown');
    assert.deepEqual(data.rankingAwardEvidence.divisions[0].rows[0].providerIds, ['R000000101', null]);
});

const unavailableAwardEvidence = [
    ['an incomplete result page', 'GetResultsAsync', result => { result.HasNextPage = true; }],
    ['a hidden result', 'GetResultsAsync', result => { result.Data[1].ShowResult = false; }],
    ['a mismatched official award entry', 'GetResultsAsync', result => { result.Data[0].RankingPoint.EventParticipantId = 109; }],
    ['a mismatched official award position', 'GetResultsAsync', result => { result.Data[1].RankingPoint.Standing = 4; }],
    ['an unsafe numeric entry ID', 'GetResultsAsync', result => {
        result.Data[0].EventParticipantId = Number('9007199254740993');
        result.Data[0].RankingPoint.EventParticipantId = result.Data[0].EventParticipantId;
    }],
    ['an amount expressed as hexadecimal', 'GetResultsAsync', result => { result.Data[1].RankingPoint.Points = '0xF'; }],
    ['a decimal amount requiring rounding', 'GetResultsAsync', result => { result.Data[1].RankingPoint.Points = '30.50000000000000003'; }],
    ['an inconsistent SAPA scope', 'GetResultsAsync', result => { result.Data[1].RankingPoint.AgeGroup = 2; }],
    ['one player on multiple awarded entries', 'GetResultsAsync', result => { result.Data[1].Player1ParticipantId = 12; }],
    ['one official identity on multiple awarded entries', 'GetResultsAsync', result => {
        result.Data[1].Player1Url = '/en/player/R000000102/duplicate';
    }],
    ['an exact roster pair with conflicting public player IDs', 'GetPlayersForClassAsync', roster => {
        roster.Participants[0].Participant.SecondPlayer.RankedinId = 'R000000299';
    }],
    ['duplicate numeric roster pairs under separate provider roster entry IDs', 'GetPlayersForClassAsync', roster => {
        roster.Participants[1].Participant.FirstPlayer.Id = 12;
        roster.Participants[1].Participant.SecondPlayer.Id = '9007199254741111';
    }],
];

for (const [label, suffix, mutate] of unavailableAwardEvidence) {
    test('preserves published draws and marks private award evidence unavailable for ' + label, async () => {
        const { source } = awardEvidenceFixture((route, args, payload) => {
            if (route.endsWith(suffix) && (args.classId ?? args.tournamentClassId) === '21') mutate(payload);
            return payload;
        });
        const [{ data }] = (await fetchArchivePage(task, source)).records;
        assert.equal(data.rankingAwardEvidenceStatus, 'unavailable');
        assert.equal(Object.hasOwn(data, 'rankingAwardEvidence'), false);
        assert.equal(data.pointsStatus, 'verified');
        assert.equal(data.draws.length, 2);
        if (label === 'a hidden result') assert.equal(data.points.divisions[0].rows.length, 1);
    });
}

test('a verified ranking list without SAPA explicitly marks the event as having no SAPA awards', async () => {
    const { source } = fixture((route, _args, payload) => route.endsWith('/GetStandingsAsync')
        ? { ...payload, Rankings: [{ Id: 111 }] } : payload);
    const [{ data }] = (await fetchArchivePage(task, source)).records;
    assert.equal(data.pointsStatus, 'no-sapa');
    assert.equal(data.points, null);
    assert.equal(data.winners.length, 2);
});

test('missing or incomplete SAPA evidence leaves the captured draws and champions available', async () => {
    const sources = [
        fixture((route, _args, payload) => route.endsWith('/GetStandingsAsync') ? { ...payload, Rankings: null } : payload).source,
        fixture((route, _args, payload) => route.endsWith('/GetStandingsAsync') ? { ...payload, Rankings: [{ Id: 'unknown' }] } : payload).source,
        fixture().source,
        fixture((route, args, payload) => {
            if (route.endsWith('/GetResultsAsync') && args.classId === '21') {
                payload.Data[0].RankingPoint = { RankingId: 15809, Points: 1, IsActive: true };
            }
            return payload;
        }).source,
    ];
    for (const source of sources) {
        const [{ data }] = (await fetchArchivePage(task, source)).records;
        assert.equal(data.pointsStatus, 'unverified');
        assert.equal(Object.hasOwn(data, 'points'), false);
        assert.equal(data.draws.length, 2);
        assert.equal(data.winners.length, 2);
    }
});

const cases = [
    ['a different tournament in the standings response', 'GetStandingsAsync', response => ({ ...response, TournamentId: 123 })],
    ['a non-final event', 'GetStandingsAsync', response => ({ ...response, IsFinished: false }), 'historical_publication_unavailable'],
    ['missing class publication flags', 'GetClassesAndDrawNamesAsync/', response => response.map(row => ({ ...row, IsPublished: undefined }))],
    ['only ShowDraws with no explicitly published class', 'GetClassesAndDrawNamesAsync/', response => response.map(row => ({ ...row, IsPublished: false, ShowDraws: true })), 'historical_publication_unavailable'],
    ['empty part of the draw catalogue', 'GetDrawsForStageAndStrengthAsync', (response, args) => args.tournamentClassId === '22' ? [] : response],
    ['an unknown draw section', 'GetDrawsForStageAndStrengthAsync', () => [{ BaseType: 'Unknown' }]],
    ['an unpublished event match response', 'GetMatchesSectionAsync', response => ({ ...response, AreMatchesPublished: false }), 'historical_publication_unavailable'],
    ['a partial match page', 'GetMatchesSectionAsync', response => ({ ...response, TotalCount: response.Matches.length + 1 })],
    ['a match linked to an unrelated division', 'GetMatchesSectionAsync', response => ({ ...response, Matches: [...response.Matches, { Id: 117, TournamentClassId: 777 }] })],
    ['an incomplete class standings page', 'GetResultsAsync', response => ({ ...response, HasMore: true })],
    ['standings for the wrong division', 'GetResultsAsync', response => ({ ...response, ClassId: 99 })],
    ['unclear champions', 'GetResultsAsync', response => ({ ...response, Data: response.Data.map(row => ({ ...row, Standing: 1 })) })],
    ['a changed class release during capture', 'GetClassesAndDrawNamesAsync/', (response, _args, calls) =>
        calls.filter(([route]) => route.endsWith('GetClassesAndDrawNamesAsync/')).length === 2
            ? response.map(row => row.Id === 21 ? { ...row, IsPublished: false } : row) : response],
];

for (const [label, suffix, change, code = 'historical_publication_incomplete'] of cases) {
    test('rejects ' + label, async () => {
        const { source } = fixture((route, args, payload, calls) => route.endsWith(suffix) ? change(payload, args, calls) : payload);
        await assert.rejects(() => fetchArchivePage(task, source), { code });
    });
}

test('a later failed draw capture never overwrites an existing publication under the archive lease', async () => {
    const previous = (await fetchArchivePage(task, fixture().source)).records[0];
    let snapshot = previous;
    let claims = 0;
    let saved;
    const { source } = fixture((route, args, payload) => route.endsWith('GetDrawsForStageAndStrengthAsync')
        && args.tournamentClassId === '22' ? [] : payload);
    await syncArchive({
        seed: async () => ({}),
        claim: async () => assert.fail('A publication pilot must not claim unrelated archive work'),
        claimPublications: async keys => {
            assert.deepEqual(keys, [task.key]);
            return claims++ ? null : { ...task, lease_id: 'fixture', attempts: 0 };
        },
        finish: async (claimed, page) => {
            assert.equal(claimed.lease_id, 'fixture');
            saved = page;
            if (page.records?.length) snapshot = page.records[0];
            return true;
        },
        status: async () => ({}),
    }, { source, targets: [task], deadline: Date.now() + 50000 });
    assert.equal(saved.state, 'retry');
    assert.equal(saved.issue, 'historical_publication_incomplete');
    assert.equal(snapshot, previous);
});
