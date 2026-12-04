import assert from 'node:assert/strict';
import test from 'node:test';
import { readRankedinHandoverEvidence } from '../supabase/functions/event-competition-handover/provider.mjs';

const providerId = '76918';
const classIds = ['183267', '183268'];
const rankingIds = ['15809', '15810'];
const fixtures = {
  GetInfoAsync: { TournamentSidebarModel: {
    TournamentId: Number(providerId), StartDate: '2099-12-07T06:00:00', TotalUniquePersonsInTournament: 0,
    Classes: classIds.map(Id => ({ Id: Number(Id), MatchType: 0 })),
    Rankings: rankingIds.map(Id => ({ Id: Number(Id), IsApproved: false })),
  } },
  GetStandingsAsync: { TournamentId: Number(providerId), IsActive: false, IsFinished: false,
    Classes: classIds.map(Id => ({ Id: Number(Id), ParticipantsType: 4 })), Rankings: rankingIds.map(Id => ({ Id: Number(Id) })) },
  GetClassesAndDrawNamesAsync: classIds.map(Id => ({ Id: Number(Id), IsPublished: false, ShowDraws: false, TournamentDraws: [] })),
  GetMatchesSectionAsync: { Matches: [], AreMatchesPublished: false, IsSchedulePublished: false, AnyLineUpPublication: false },
  GetPlayersTabAsync: classIds.map(Id => ({ Id: Number(Id) })),
  GetPlayersForClassAsync: { ParticipantType: 4, Participants: [], Teams: [], HasRating: false,
    HasNotConfirmedParticipants: false, HasInvalidLicenseParticipants: false },
  GetResultsAsync: { CanEdit: false, RatingId: null, AgeGroup: 0, Data: [], StartDate: '0001-01-01T00:00:00' },
};

function provider(transform = (_route, _query, data) => Response.json(data)) {
  const calls = [];
  const fetcher = async (url, options) => {
    assert.equal(url.origin, 'https://api.rankedin.com');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'omit');
    assert.ok(options.signal);
    const route = url.pathname.match(/^\/v1\/tournament\/([A-Za-z]+)\/?$/)?.[1];
    assert.ok(Object.hasOwn(fixtures, route));
    const query = Object.fromEntries(url.searchParams);
    assert.equal(query.id ?? query.tournamentId ?? query.Id, providerId);
    calls.push([route, query]);
    return transform(route, query, structuredClone(fixtures[route]), calls);
  };
  return { fetcher, calls };
}

test('verifies every exact publicly uncovered class, both match states and all rankings before returning clear', async () => {
  const { fetcher, calls } = provider();
  const evidence = await readRankedinHandoverEvidence(providerId, { fetcher });
  assert.deepEqual(evidence, { state: 'clear', reason: null, providerId, checkedAt: evidence.checkedAt });
  assert.equal(new Date(evidence.checkedAt).toISOString(), evidence.checkedAt);
  assert.deepEqual(calls.filter(([route]) => route === 'GetPlayersForClassAsync').map(([, query]) => query.tournamentClassId), classIds);
  assert.deepEqual(calls.filter(([route]) => route === 'GetResultsAsync').map(([, query]) => [query.classId, query.rankingId]),
    classIds.flatMap(classId => rankingIds.map(rankingId => [classId, rankingId])));
  assert.deepEqual(calls.filter(([route]) => route === 'GetMatchesSectionAsync').map(([, query]) => query.isFinished),
    ['false', 'true', 'false', 'true']);
  assert.equal(calls.filter(([route]) => route === 'GetInfoAsync').length, 2);
});

const scenarios = [
  ['a published draw', 'draw_published', 'blocked', 'GetClassesAndDrawNamesAsync', data => { data[1].IsPublished = true; }],
  ['a saved draft draw', 'draw_exists', 'blocked', 'GetClassesAndDrawNamesAsync', data => { data[1].TournamentDraws = [{}]; }],
  ['a lineup publication', 'schedule_exists', 'blocked', 'GetMatchesSectionAsync', data => { data.AnyLineUpPublication = true; }],
  ['a saved scheduled match', 'schedule_exists', 'blocked', 'GetMatchesSectionAsync', data => { data.Matches.push({ Id: 101 }); }],
  ['a finished match otherwise missing from the public schedule', 'results_exist', 'blocked', 'GetMatchesSectionAsync', (data, query) => {
    if (query.isFinished === 'true') data.Matches.push({ Id: 101, MatchResult: { IsPlayed: true } });
  }],
  ['standings in a secondary ranking', 'results_exist', 'blocked', 'GetResultsAsync', (data, query) => {
    if (query.classId === classIds[1] && query.rankingId === rankingIds[1]) data.Data.push({ Standing: 1, Name: 'Synthetic player' });
  }],
  ['a finished tournament', 'results_exist', 'blocked', 'GetStandingsAsync', data => { data.IsFinished = true; }],
  ['a provider event that has started', 'source_started', 'blocked', 'GetInfoAsync', data => {
    data.TournamentSidebarModel.StartDate = '2020-12-07T06:00:00';
  }],
  ['provider entry totals even when the draw is unpublished', 'external_entries', 'blocked', 'GetInfoAsync', data => {
    data.TournamentSidebarModel.TotalUniquePersonsInTournament = 8;
  }],
  ['an external team found despite a zero total', 'external_entries', 'blocked', 'GetPlayersForClassAsync', (data, query) => {
    if (query.tournamentClassId === classIds[1]) data.Teams.push({ Name: 'Synthetic team' });
  }],
  ['unconfirmed external entries', 'external_entries', 'blocked', 'GetPlayersForClassAsync', data => { data.HasNotConfirmedParticipants = true; }],
  ['a provider event with a different exact ID', 'identity_unverified', 'unavailable', 'GetStandingsAsync', data => { data.TournamentId = 1; }],
  ['a class response with another division ID', 'identity_unverified', 'unavailable', 'GetPlayersForClassAsync', data => { data.ClassId = 2; }],
  ['a class response without the expected divisions', 'evidence_incomplete', 'unavailable', 'GetClassesAndDrawNamesAsync', data => { data.pop(); }],
  ['a duplicate roster class', 'evidence_incomplete', 'unavailable', 'GetPlayersTabAsync', data => { data[1].Id = data[0].Id; }],
  ['a missing in-progress result publication flag', 'evidence_incomplete', 'unavailable', 'GetMatchesSectionAsync', data => { delete data.IsSchedulePublished; }],
  ['a roster containing only an incomplete page', 'evidence_incomplete', 'unavailable', 'GetPlayersForClassAsync', data => { data.TotalCount = 2; }],
  ['an unreadable roster', 'evidence_incomplete', 'unavailable', 'GetPlayersForClassAsync', data => { data.Participants = null; }],
  ['a withheld roster', 'evidence_incomplete', 'unavailable', 'GetPlayersForClassAsync', data => { data.AreParticipantsPublished = false; }],
  ['a withheld result', 'evidence_incomplete', 'unavailable', 'GetResultsAsync', data => { data.IsPublished = false; }],
  ['a saved draw detected on the final check', 'draw_published', 'blocked', 'GetClassesAndDrawNamesAsync', (data, _query, calls) => {
    if (calls.filter(([name]) => name === 'GetClassesAndDrawNamesAsync').length > 1) data[0].IsPublished = true;
  }],
];

for (const [subject, reason, state, target, change] of scenarios) {
  test(`prevents handover when the provider shows ${subject}`, async () => {
    const { fetcher } = provider((route, query, data, calls) => {
      if (route === target) change(data, query, calls);
      return Response.json(data);
    });
    const report = await readRankedinHandoverEvidence(providerId, { fetcher });
    assert.deepEqual(report, { providerId, state, reason, checkedAt: report.checkedAt });
    assert.doesNotMatch(JSON.stringify(report), /Synthetic|Participant|Teams/);
  });
}

test('rejects unsafe requested IDs before making any provider request', async () => {
  const { fetcher, calls } = provider();
  for (const id of [null, 76918, '076918', '76918?path=admin', '9223372036854775808', 'https://rankedin.com/tournament/76918']) {
    const result = await readRankedinHandoverEvidence(id, { fetcher });
    assert.equal(result.providerId, null);
    assert.equal(result.reason, 'identity_unverified');
  }
  assert.equal(calls.length, 0);
});

test('reports transport failures and malformed, stale or oversized bodies as unavailable', async () => {
  const broken = [
    [() => new Response(null, { status: 429 }), 'source_unavailable'],
    [() => new Response(null, { status: 302, headers: { Location: 'https://fixture.invalid' } }), 'source_unavailable'],
    [data => Response.json(data, { headers: { Age: '600' } }), 'source_unavailable'],
    [() => new Response('<provider failure>'), 'evidence_incomplete'],
    [() => new Response('x'.repeat(512 * 1024 + 1)), 'evidence_incomplete'],
  ];
  for (const [reply, reason] of broken) {
    const { fetcher } = provider((route, _query, data) => route === 'GetInfoAsync' ? reply(data) : Response.json(data));
    const report = await readRankedinHandoverEvidence(providerId, { fetcher });
    assert.equal(report.state, 'unavailable');
    assert.equal(report.reason, reason);
  }
  const { fetcher, calls } = provider();
  const report = await readRankedinHandoverEvidence(providerId, { fetcher, signal: AbortSignal.abort() });
  assert.equal(report.reason, 'source_unavailable');
  assert.equal(calls.length, 0);
});
