import assert from 'node:assert/strict';
import test from 'node:test';
import { readRankedinHandoverEvidence, readRankedinHandoverGuestEvidence } from '../supabase/functions/event-competition-handover/provider.mjs';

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

const alice = 'R000000021';
const bob = 'R000000022';
const carol = 'R000000023';
const dan = 'R000000024';
const guest = 'F000000030';
const [open, advanced] = classIds;
const openEntry = '31';
const advancedEntry = '32';
const side = (RankedinId, Id) => ({ RankedinId, Id, HasAccepted: true, Name: 'Fixture private name', Contact: 'fixture@invalid' });
const pair = (id, first, second) => ({ Participant: {
  TournamentPlayerId: id, EventParticipantId: 0, FirstPlayer: first, SecondPlayer: second, DoublesPaidSum: 12,
} });

function populatedProvider({ rowsByClass = {
  [open]: [pair(openEntry, side(alice, 211), side(bob, 212))],
  [advanced]: [pair(advancedEntry, side(alice, 211), side(carol, 213))],
}, totalPeople = 3, transform = (_route, _query, data) => Response.json(data), profiles = {} } = {}) {
  const source = provider((route, query, data, calls) => {
    if (route === 'GetInfoAsync') data.TournamentSidebarModel.TotalUniquePersonsInTournament = totalPeople;
    if (route === 'GetPlayersForClassAsync') {
      data.Participants = structuredClone(rowsByClass[query.tournamentClassId]);
      data.TotalCount = data.Participants.length;
      // The exact count attests the array including when a no-more alias is absent.
      if (query.tournamentClassId === open) data.HasMore = false;
    }
    return transform(route, query, data, calls);
  });
  const reads = [];
  const fetcher = async (url, options) => {
    if (url.pathname !== '/v1/player/playerprofileinfoasync') return source.fetcher(url, options);
    const rankedinId = url.searchParams.get('rankedinId');
    assert.equal(url.hostname, 'api.rankedin.com');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.equal(url.searchParams.get('language'), 'en');
    reads.push(rankedinId);
    return profiles[rankedinId] ? Response.json(profiles[rankedinId]) : new Response(null, { status: 404 });
  };
  return { fetcher, calls: source.calls, reads };
}

test('only the opt-in path carries complete exact registered pairs, including a player registered in two classes', async () => {
  const { fetcher, calls, reads } = populatedProvider();
  const previous = await readRankedinHandoverEvidence(providerId, { fetcher });
  assert.equal(previous.state, 'blocked');
  assert.equal(previous.reason, 'external_entries');
  assert.equal(previous.roster, undefined);
  assert.equal(calls.some(([route]) => route === 'GetPlayersForClassAsync'), false);

  const report = await readRankedinHandoverEvidence(providerId, { fetcher, allowRegisteredRoster: true });
  assert.equal(report.state, 'clear');
  assert.deepEqual(report.roster, { totalPeople: 3, classes: [
    { classId: open, totalEntries: 1, entries: [{ entryId: openEntry, players: [alice, bob], guestProof: null, guestIdentity: null }] },
    { classId: advanced, totalEntries: 1, entries: [{ entryId: advancedEntry, players: [alice, carol], guestProof: null, guestIdentity: null }] },
  ] });
  assert.doesNotMatch(JSON.stringify(report), /DoublesPaidSum|Fixture private name|fixture@invalid|\[211,212\]/);
  assert.deepEqual(reads, []);
  assert.deepEqual(calls.filter(([route]) => route === 'GetPlayersForClassAsync').map(([, query]) => query.tournamentClassId),
    [open, advanced, open, advanced]);
  assert.equal(calls.filter(([route]) => route === 'GetResultsAsync').length, 8);

  const empty = provider();
  const emptyReport = await readRankedinHandoverEvidence(providerId, { fetcher: empty.fetcher, allowRegisteredRoster: true });
  assert.equal(emptyReport.state, 'clear');
  assert.equal(emptyReport.roster, undefined);
  assert.equal(empty.calls.filter(([route]) => route === 'GetPlayersForClassAsync').length, 2);
});

const guestPairs = { [open]: [pair(openEntry, side(guest, 230), side(alice, 211))], [advanced]: [] };
const officialProfiles = {
  [alice]: { IsFake: false, Id: 211, Header: { PlayerId: 211, RankedinId: alice } },
  [guest]: { IsFake: true, Id: 230, Header: { PlayerId: 0, RankedinId: guest } },
};

test('retains the guest slot orientation and the exact same proof as dedicated owner review', async () => {
  const { fetcher, reads } = populatedProvider({ rowsByClass: guestPairs, totalPeople: 2, profiles: officialProfiles });
  const reviewedGuest = await readRankedinHandoverGuestEvidence(providerId, { classId: open, entryId: openEntry, fetcher });
  const report = await readRankedinHandoverEvidence(providerId, { allowRegisteredRoster: true, fetcher });
  assert.equal(report.state, 'clear');
  const { guestIdentity } = report.roster.classes[0].entries[0];
  assert.deepEqual(report.roster, { totalPeople: 2, classes: [
    { classId: open, totalEntries: 1, entries: [{ entryId: openEntry, players: [null, alice], guestProof: reviewedGuest.sourceProof, guestIdentity }] },
    { classId: advanced, totalEntries: 0, entries: [] },
  ] });
  assert.match(report.roster.classes[0].entries[0].guestProof, /^[a-f0-9]{64}$/);
  assert.match(guestIdentity, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(report), /F000000030|Fixture private name|(?:"|:)(?:211|230)(?=[,}"])/);
  assert.deepEqual(reads, [alice, guest, alice, guest]);
});

test('elides guest identifiers while allowing the same proved guest to enter a second class', async () => {
  const { fetcher, reads } = populatedProvider({ rowsByClass: {
    [open]: guestPairs[open],
    [advanced]: [pair(advancedEntry, side(bob, 212), side(guest, 230))],
  }, totalPeople: 3, profiles: { ...officialProfiles, [bob]: { IsFake: false, Id: 212, Header: { PlayerId: 212, RankedinId: bob } } } });
  const report = await readRankedinHandoverEvidence(providerId, { allowRegisteredRoster: true, fetcher });
  assert.equal(report.state, 'clear');
  const [first, second] = report.roster.classes.map(division => division.entries[0]);
  assert.deepEqual(second.players, [bob, null]);
  assert.equal(first.guestIdentity, second.guestIdentity);
  assert.notEqual(first.guestProof, second.guestProof);
  assert.deepEqual(reads.sort(), [alice, bob, guest].sort());
});

test('fails closed if exact per-class coverage, membership or guest profile evidence is missing', async () => {
  const variants = [
    { transform: (route, _query, data) => {
      if (route === 'GetPlayersForClassAsync') delete data.TotalCount;
      return Response.json(data);
    } },
    { transform: (route, _query, data) => Response.json(route === 'GetPlayersForClassAsync' ? { ...data, HasNextPage: true } : data) },
    { transform: (route, _query, data) => Response.json(route === 'GetPlayersForClassAsync'
      ? { ...data, IsVisible: false } : data) },
    { totalPeople: 4 },
    { rowsByClass: { [open]: [pair(openEntry, side(alice, 211), null)], [advanced]: [] }, totalPeople: 2 },
    { rowsByClass: { [open]: [pair(openEntry, side(alice, 211), side(bob, 211))], [advanced]: [] }, totalPeople: 2 },
    { rowsByClass: { [open]: [pair(openEntry, side(alice, 211), side(bob, 212))],
      [advanced]: [pair(advancedEntry, side(carol, 212), side(dan, 214))] }, totalPeople: 4 },
    { rowsByClass: guestPairs, totalPeople: 2, profiles: { ...officialProfiles, [guest]: { ...officialProfiles[guest], Id: 999 } } },
  ];
  for (const scenario of variants) {
    const { fetcher } = populatedProvider(scenario);
    const report = await readRankedinHandoverEvidence(providerId, { allowRegisteredRoster: true, fetcher });
    assert.equal(report.state, 'blocked');
    assert.equal(report.reason, 'external_entries');
    assert.equal(report.roster, undefined);
  }
});

test('checks the whole exact roster again and detects draws, fixtures and rankings released after initial checks', async () => {
  const cases = [
    ['GetPlayersForClassAsync', 'external_entries', (data, query) => {
      if (query.tournamentClassId === open) data.Participants[0] = pair(openEntry, side(dan, 214), side(alice, 211));
    }],
    ['GetInfoAsync', 'external_entries', data => { data.TournamentSidebarModel.TotalUniquePersonsInTournament = 3; }],
    ['GetClassesAndDrawNamesAsync', 'draw_published', data => { data[0].IsPublished = true; }],
    ['GetMatchesSectionAsync', 'schedule_exists', data => { data.IsSchedulePublished = true; }],
    ['GetResultsAsync', 'results_exist', data => { data.Data = [{ Standing: 1 }]; }],
  ];
  for (const [target, reason, publish] of cases) {
    const { fetcher, reads } = populatedProvider({ rowsByClass: guestPairs, totalPeople: 2, profiles: officialProfiles,
      transform: (route, query, data, calls) => {
        if (route === target && calls.filter(([name, earlierQuery]) => name === route
          && JSON.stringify(earlierQuery) === JSON.stringify(query)).length > 1) publish(data, query);
        return Response.json(data);
      } });
    const report = await readRankedinHandoverEvidence(providerId, { allowRegisteredRoster: true, fetcher });
    assert.equal(report.state, 'blocked');
    assert.equal(report.reason, reason);
    assert.equal(report.roster, undefined);
    assert.deepEqual(reads, [alice, guest]);
  }

  const earlyDraw = populatedProvider({ transform: (route, _query, data) => {
    if (route === 'GetClassesAndDrawNamesAsync') data[0].TournamentDraws = [{}];
    return Response.json(data);
  } });
  const refused = await readRankedinHandoverEvidence(providerId, { allowRegisteredRoster: true, fetcher: earlyDraw.fetcher });
  assert.equal(refused.reason, 'draw_exists');
  assert.equal(earlyDraw.calls.filter(([route]) => route === 'GetPlayersForClassAsync').length, 0);
});
