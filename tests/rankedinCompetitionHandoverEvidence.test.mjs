import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readRankedinClassSetupEvidence, readRankedinHandoverEvidence, readRankedinHandoverGuestEvidence,
} from '../supabase/functions/event-competition-handover/provider.mjs';

const providerId = '76918';
const classIds = ['183267', '183268'];
const classNames = ["Men's Open", "Men's Advanced"];
const rankingIds = ['15809', '15810'];
const fixtures = {
  GetInfoAsync: { TournamentSidebarModel: {
    TournamentId: Number(providerId), StartDate: '2099-12-07T06:00:00', TotalUniquePersonsInTournament: 0,
    EventState: 5,
    Classes: classIds.map((Id, i) => ({ Id: Number(Id), Name: classNames[i], MatchType: 0 })),
    Rankings: rankingIds.map(Id => ({ Id: Number(Id), IsApproved: false })),
  } },
  GetStandingsAsync: { TournamentId: Number(providerId), IsActive: false, IsFinished: false,
    Classes: classIds.map((Id, i) => ({ Id: Number(Id), Name: classNames[i], ParticipantsType: 4 })), Rankings: rankingIds.map(Id => ({ Id: Number(Id) })) },
  GetClassesAndDrawNamesAsync: classIds.map(Id => ({ Id: Number(Id), IsPublished: false, ShowDraws: false, TournamentDraws: [] })),
  GetMatchesSectionAsync: { Matches: [], AreMatchesPublished: false, IsSchedulePublished: false, AnyLineUpPublication: false },
  GetPlayersTabAsync: classIds.map((Id, i) => ({ Id: Number(Id), Name: classNames[i] })),
  GetPlayersForClassAsync: { ParticipantType: 4, Participants: [], Teams: [], HasRating: false,
    HasNotConfirmedParticipants: false, HasInvalidLicenseParticipants: false },
  GetResultsAsync: { CanEdit: false, RatingId: null, AgeGroup: 0, Data: [], StartDate: '0001-01-01T00:00:00' },
  GetLayoutNomenclatures: {
    EventStates: { Upcoming: 1, Canceled: 2, Active: 3, Finished: 4, SignupClosed: 5, GeneratingMatches: 6, MatchesGenerated: 7 },
    EventStatesReversed: { 1: 'Upcoming', 2: 'Canceled', 3: 'Active', 4: 'Finished', 5: 'SignupClosed', 6: 'GeneratingMatches', 7: 'MatchesGenerated' },
    ParticipantType: { Player: 1, Team: 2, Club: 3, Doubles: 4 },
    ParticipantTypeDescriptions: { 4: { name: 'Doubles' } },
  },
  GetJoinTournamentAsync: { Id: Number(providerId), HasClasses: true, EventState: 5 },
};

function provider(transform = (_route, _query, data) => Response.json(data)) {
  const calls = [];
  const fetcher = async (url, options) => {
    assert.equal(url.origin, 'https://api.rankedin.com');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'omit');
    assert.ok(options.signal);
    const route = url.pathname.match(/^\/v1\/(?:tournament|nomenclature)\/([A-Za-z]+)\/?$/)?.[1];
    assert.ok(Object.hasOwn(fixtures, route));
    const query = Object.fromEntries(url.searchParams);
    if (route === 'GetLayoutNomenclatures') {
      assert.equal(url.pathname, '/v1/nomenclature/GetLayoutNomenclatures');
      assert.deepEqual(query, {});
    } else {
      assert.equal(query.id ?? query.tournamentId ?? query.Id, providerId);
    }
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
  assert.equal(calls.some(([route]) => ['GetLayoutNomenclatures', 'GetJoinTournamentAsync'].includes(route)), false);
});

test('external cutover verifies the global SignupClosed state twice without relying on the advertised date', async () => {
  const { fetcher, calls } = provider((route, _query, data) => {
    if (route === 'GetInfoAsync') data.TournamentSidebarModel.ClosingDate = '2099-12-06T00:00:00';
    return Response.json(data);
  });
  const report = await readRankedinHandoverEvidence(providerId, { fetcher, requireClosedRegistration: true });
  assert.deepEqual(report, { providerId, state: 'clear', reason: null, checkedAt: report.checkedAt, registrationClosed: true });
  assert.equal(calls.filter(([route]) => route === 'GetLayoutNomenclatures').length, 1);
  assert.equal(calls.filter(([route]) => route === 'GetInfoAsync').length, 2);
  assert.deepEqual(calls.filter(([route]) => route === 'GetJoinTournamentAsync').map(([, params]) => params),
    [{ tournamentId: providerId }, { tournamentId: providerId }]);
  assert.equal(calls.at(-1)[0], 'GetJoinTournamentAsync');
});

test('external cutover uses the provider state catalog and rejects contradictory or unscoped signup evidence', async () => {
  const readings = [
    ['matching closed under a different provider enum', 'clear', null, (route, data) => {
      if (route === 'GetLayoutNomenclatures') {
        data.EventStates = { Upcoming: 10, SignupClosed: 50 };
        data.EventStatesReversed = { 10: 'Upcoming', 50: 'SignupClosed' };
      }
      if (route === 'GetInfoAsync') data.TournamentSidebarModel.EventState = 50;
      if (route === 'GetJoinTournamentAsync') data.EventState = 50;
    }],
    ['matching open after the scheduled closing date', 'blocked', 'registration_open', (route, data) => {
      if (route === 'GetInfoAsync') Object.assign(data.TournamentSidebarModel,
        { EventState: 1, ClosingDate: '2020-12-06T00:00:00' });
      if (route === 'GetJoinTournamentAsync') data.EventState = 1;
    }],
    ['scheduled date without the actual signup state', 'unavailable', 'registration_unverified', (route, data) => {
      if (route === 'GetInfoAsync') {
        data.TournamentSidebarModel.ClosingDate = '2020-12-06T00:00:00';
        delete data.TournamentSidebarModel.EventState;
      }
    }],
    ['disagreeing source reads', 'unavailable', 'registration_unverified', (route, data) => {
      if (route === 'GetJoinTournamentAsync') data.EventState = 1;
    }],
    ['unknown but agreeing state', 'unavailable', 'registration_unverified', (route, data) => {
      if (route === 'GetInfoAsync') data.TournamentSidebarModel.EventState = 6;
      if (route === 'GetJoinTournamentAsync') data.EventState = 6;
    }],
    ['missing Join source identity', 'unavailable', 'registration_unverified', (route, data) => {
      if (route === 'GetJoinTournamentAsync') delete data.Id;
    }],
    ['unexpected Join source identity', 'unavailable', 'identity_unverified', (route, data) => {
      if (route === 'GetJoinTournamentAsync') data.Id = 1;
    }],
    ['missing Join classes', 'unavailable', 'registration_unverified', (route, data) => {
      if (route === 'GetJoinTournamentAsync') data.HasClasses = false;
    }],
    ['inconsistent enum catalog', 'unavailable', 'registration_unverified', (route, data) => {
      if (route === 'GetLayoutNomenclatures') data.EventStatesReversed[5] = 'Upcoming';
    }],
  ];
  for (const [label, state, reason, modify] of readings) {
    const { fetcher } = provider((route, _query, data) => {
      modify(route, data);
      return Response.json(data);
    });
    const report = await readRankedinHandoverEvidence(providerId, { fetcher, requireClosedRegistration: true });
    assert.equal(report.state, state, label);
    assert.equal(report.reason, reason, label);
    assert.equal(report.registrationClosed, state === 'clear' ? true : undefined, label);
  }
});

test('external cutover detects if signup reopens on the final provider read', async () => {
  const { fetcher, calls } = provider((route, _query, data, reads) => {
    if (reads.filter(([name]) => name === route).length === 2) {
      if (route === 'GetInfoAsync') data.TournamentSidebarModel.EventState = 1;
      if (route === 'GetJoinTournamentAsync') data.EventState = 1;
    }
    return Response.json(data);
  });
  const report = await readRankedinHandoverEvidence(providerId, { fetcher, requireClosedRegistration: true });
  assert.deepEqual(report, { providerId, state: 'blocked', reason: 'registration_open', checkedAt: report.checkedAt });
  assert.equal(calls.filter(([route]) => route === 'GetJoinTournamentAsync').length, 2);
});

test('external cutover reports missing public Join or state catalog responses as unverified', async () => {
  for (const target of ['GetLayoutNomenclatures', 'GetJoinTournamentAsync']) {
    const { fetcher } = provider((route, _query, data) =>
      route === target ? new Response(null, { status: 403 }) : Response.json(data));
    const report = await readRankedinHandoverEvidence(providerId, { fetcher, requireClosedRegistration: true });
    assert.deepEqual(report, { providerId, state: 'unavailable', reason: 'registration_unverified', checkedAt: report.checkedAt });
  }
});

test('class setup verifies exact doubles labels before play with open or closed signup and no usable roster', async () => {
  for (const registrationState of [1, 5]) {
    const { fetcher, calls } = provider((route, _query, data) => {
      if (route === 'GetInfoAsync') {
        data.TournamentSidebarModel.EventState = registrationState;
        delete data.TournamentSidebarModel.TotalUniquePersonsInTournament;
      }
      if (route === 'GetPlayersTabAsync') {
        data.reverse();
        Object.assign(data[0], { PrivateRoster: ['Synthetic player'], TotalCount: 12, HasMore: true });
      }
      return Response.json(data);
    });
    const report = await readRankedinClassSetupEvidence(providerId, { fetcher });
    assert.deepEqual(report, { providerId, checkedAt: report.checkedAt, state: 'ready', reason: null,
      classes: classIds.map((classId, i) => ({ classId, name: classNames[i] })) });
    assert.equal(new Date(report.checkedAt).toISOString(), report.checkedAt);
    assert.equal(calls.filter(([route]) => route === 'GetInfoAsync').length, 2);
    assert.equal(calls.filter(([route]) => route === 'GetStandingsAsync').length, 2);
    assert.equal(calls.filter(([route]) => route === 'GetPlayersTabAsync').length, 2);
    assert.equal(calls.some(([route]) => ['GetJoinTournamentAsync', 'GetPlayersForClassAsync'].includes(route)), false);
    const expectedResults = classIds.flatMap(classId => rankingIds.map(rankingId => [classId, rankingId]));
    assert.deepEqual(calls.filter(([route]) => route === 'GetResultsAsync').map(([, query]) => [query.classId, query.rankingId]),
      [...expectedResults, ...expectedResults]);
  }
});

test('class setup blocks unsupported formats, unverified scope, stale evidence and competition in progress', async () => {
  const cases = [
    ['unavailable', 'evidence_incomplete', 'GetLayoutNomenclatures', data => { data.ParticipantType.Doubles = 3; }],
    ['blocked', 'unsupported_class_type', 'GetStandingsAsync', data => { data.Classes[0].ParticipantsType = 1; }],
    ['unavailable', 'evidence_incomplete', 'GetStandingsAsync', data => { data.Classes[0].ParticipantsType = 999; }],
    ['unavailable', 'evidence_incomplete', 'GetStandingsAsync', data => { delete data.Classes[0].ParticipantsType; }],
    ['unavailable', 'evidence_incomplete', 'GetPlayersTabAsync', data => { data[0].ParticipantType = 1; }],
    ['unavailable', 'identity_unverified', 'GetInfoAsync', data => { data.TournamentSidebarModel.Classes[0].TournamentId = 1; }],
    ['unavailable', 'evidence_incomplete', 'GetInfoAsync', data => { data.TournamentSidebarModel.Classes.pop(); }],
    ['unavailable', 'evidence_incomplete', 'GetPlayersTabAsync', data => { data[0].Name = 'Another class'; }],
    ['unavailable', 'evidence_incomplete', 'GetStandingsAsync', data => { data.Classes[0].Name = 'Unsafe\u0000name'; }],
    ['blocked', 'source_canceled', 'GetInfoAsync', data => { data.TournamentSidebarModel.EventState = 2; }],
    ['blocked', 'source_started', 'GetInfoAsync', data => { data.TournamentSidebarModel.EventState = 3; }],
    ['blocked', 'source_started', 'GetInfoAsync', data => { data.TournamentSidebarModel.StartDate = '2000-01-01T00:00:00'; }],
    ['blocked', 'results_exist', 'GetStandingsAsync', data => { data.IsFinished = true; }],
    ['blocked', 'draw_exists', 'GetInfoAsync', data => { data.TournamentSidebarModel.EventState = 7; }],
    ['blocked', 'draw_published', 'GetClassesAndDrawNamesAsync', data => { data[1].IsPublished = true; }],
    ['blocked', 'draw_exists', 'GetClassesAndDrawNamesAsync', data => { data[1].TournamentDraws.push({ Id: 1 }); }],
    ['blocked', 'schedule_exists', 'GetMatchesSectionAsync', data => { data.IsSchedulePublished = true; }],
    ['blocked', 'results_exist', 'GetMatchesSectionAsync', data => {
      data.Matches.push({ Id: 1, MatchResult: { IsPlayed: true } });
    }],
    ['blocked', 'results_exist', 'GetResultsAsync', data => { data.Data.push({ Standing: 1 }); }],
  ];
  for (const [state, reason, target, change] of cases) {
    const { fetcher } = provider((route, _query, data) => {
      if (route === target) change(data);
      return Response.json(data);
    });
    const report = await readRankedinClassSetupEvidence(providerId, { fetcher });
    assert.deepEqual(report, { providerId, checkedAt: report.checkedAt, state, reason }, target);
  }
});

test('class setup rejects a provider class rename or newly published results detected on recheck', async () => {
  const renamed = provider((route, _query, data, calls) => {
    if (calls.filter(([name]) => name === route).length === 2) {
      if (route === 'GetInfoAsync') data.TournamentSidebarModel.Classes[0].Name = 'Renamed class';
      if (route === 'GetStandingsAsync') data.Classes[0].Name = 'Renamed class';
      if (route === 'GetPlayersTabAsync') data[0].Name = 'Renamed class';
    }
    return Response.json(data);
  });
  const published = provider((route, _query, data, calls) => {
    if (route === 'GetResultsAsync' && calls.filter(([name]) => name === route).length > classIds.length * rankingIds.length) {
      data.Data.push({ Standing: 1 });
    }
    return Response.json(data);
  });
  const first = await readRankedinClassSetupEvidence(providerId, { fetcher: renamed.fetcher });
  const second = await readRankedinClassSetupEvidence(providerId, { fetcher: published.fetcher });
  assert.deepEqual(first, { providerId, checkedAt: first.checkedAt, state: 'unavailable', reason: 'evidence_incomplete' });
  assert.deepEqual(second, { providerId, checkedAt: second.checkedAt, state: 'blocked', reason: 'results_exist' });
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

test('closed external signup and the exact populated roster must both be verified for handover', async () => {
  const { fetcher, calls } = populatedProvider();
  const report = await readRankedinHandoverEvidence(providerId, {
    fetcher, allowRegisteredRoster: true, requireClosedRegistration: true,
  });
  assert.equal(report.state, 'clear');
  assert.equal(report.registrationClosed, true);
  assert.equal(report.roster.totalPeople, 3);
  assert.deepEqual(report.roster.classes.map(({ totalEntries }) => totalEntries), [1, 1]);
  assert.equal(calls.at(-1)[0], 'GetJoinTournamentAsync');

  const unavailable = populatedProvider({ transform(route, _query, data) {
    if (route === 'GetPlayersForClassAsync') delete data.TotalCount;
    return Response.json(data);
  } });
  const blocked = await readRankedinHandoverEvidence(providerId, {
    fetcher: unavailable.fetcher, allowRegisteredRoster: true, requireClosedRegistration: true,
  });
  assert.equal(blocked.reason, 'external_entries');
  assert.equal(blocked.registrationClosed, undefined);
});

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

const rosterExport = { classes: [
  { name: classNames[1], players: [carol, alice] },
  { name: classNames[0], players: [bob, alice] },
] };

test('receipt evidence carries exact RankedIn member IDs only for the requested server-side review', async () => {
  const { fetcher } = populatedProvider();
  const options = { fetcher, allowRegisteredRoster: true, requireClosedRegistration: true };
  const ordinary = await readRankedinHandoverEvidence(providerId, options);
  assert.equal(ordinary.receiptMembers, undefined);
  const proof = await readRankedinHandoverEvidence(providerId, { ...options, includeReceiptMembers: true });
  assert.equal(proof.state, 'clear');
  assert.deepEqual(proof.roster, ordinary.roster);
  assert.deepEqual(proof.receiptMembers, [
    { classId: open, entryId: openEntry, className: classNames[0], players: [
      { providerPlayerId: alice, participantId: '211' }, { providerPlayerId: bob, participantId: '212' },
    ] },
    { classId: advanced, entryId: advancedEntry, className: classNames[1], players: [
      { providerPlayerId: alice, participantId: '211' }, { providerPlayerId: carol, participantId: '213' },
    ] },
  ]);
  assert.doesNotMatch(JSON.stringify(proof), /DoublesPaidSum|Fixture private name|fixture@invalid/);
});

test('receipt evidence rejects changes to names across both RankedIn reads and omits incomplete member pairs', async () => {
  const changed = populatedProvider({ transform(route, _query, data, calls) {
    if (calls.filter(([name]) => name === 'GetInfoAsync').length === 2) {
      const classes = route === 'GetInfoAsync' ? data.TournamentSidebarModel.Classes
        : route === 'GetStandingsAsync' ? data.Classes : route === 'GetPlayersTabAsync' ? data : null;
      if (classes) classes[0].Name = 'Different provider label';
    }
    return Response.json(data);
  } });
  const options = { allowRegisteredRoster: true, requireClosedRegistration: true, includeReceiptMembers: true };
  const rejected = await readRankedinHandoverEvidence(providerId, { ...options, fetcher: changed.fetcher });
  assert.equal(rejected.state, 'blocked');
  assert.equal(rejected.receiptMembers, undefined);
  const incomplete = populatedProvider({ rowsByClass: {
    [open]: [pair(openEntry, side(alice, 0), side(bob, 212))],
    [advanced]: [pair(advancedEntry, side(alice, 211), side(carol, 213))],
  } });
  const partial = await readRankedinHandoverEvidence(providerId, { ...options, fetcher: incomplete.fetcher });
  assert.equal(partial.state, 'clear');
  assert.deepEqual(partial.receiptMembers.map(row => row.classId), [advanced]);
});

function withoutClassCounts(route, _query, data) {
  if (route === 'GetPlayersForClassAsync') delete data.TotalCount;
  return Response.json(data);
}

test('uses the exact exported membership of each class when public RankedIn exposes no class totals', async () => {
  const { fetcher, calls } = populatedProvider({ transform: withoutClassCounts });
  const report = await readRankedinHandoverEvidence(providerId, { fetcher, allowRegisteredRoster: true, rosterExport });
  assert.equal(report.state, 'clear');
  assert.deepEqual(report.roster, { totalPeople: 3, classes: [
    { classId: open, totalEntries: 1, entries: [{ entryId: openEntry, players: [alice, bob], guestProof: null, guestIdentity: null }] },
    { classId: advanced, totalEntries: 1, entries: [{ entryId: advancedEntry, players: [alice, carol], guestProof: null, guestIdentity: null }] },
  ] });
  assert.deepEqual(calls.filter(([route]) => route === 'GetPlayersForClassAsync').map(([, params]) => params.tournamentClassId),
    [open, advanced, open, advanced]);
  assert.doesNotMatch(JSON.stringify(report), /Men's|fixture@invalid/);
});

test('checks the uploaded classes even if RankedIn publishes complete counts for both classes', async () => {
  const { fetcher } = populatedProvider();
  const options = { allowRegisteredRoster: true, fetcher };
  const correct = await readRankedinHandoverEvidence(providerId, { ...options, rosterExport });
  assert.equal(correct.state, 'clear');
  const invalidExports = [
    // The same tournament-wide identities in different classes cannot prove a roster.
    { classes: rosterExport.classes.map(({ name, players }, i) => ({ name: classNames[i], players })) },
    { classes: [...rosterExport.classes, { name: 'Unknown class', players: [alice, bob] }] },
    { classes: [...rosterExport.classes, rosterExport.classes[0]] },
    { classes: [{ name: classNames[0], players: [alice, bob, bob] }] },
    { classes: [{ name: classNames[0], players: [alice, 'R000000000'] }] },
    { classes: [{ name: classNames[0], players: [alice, 'r000000022'] }] },
    { classes: [] },
  ];
  for (const upload of invalidExports) {
    const result = await readRankedinHandoverEvidence(providerId, { ...options, rosterExport: upload });
    assert.equal(result.state, 'blocked');
    assert.equal(result.reason, 'export_mismatch');
    assert.equal(result.roster, undefined);
  }
  const empty = await readRankedinHandoverEvidence(providerId,
    { ...options, rosterExport, fetcher: provider().fetcher });
  assert.equal(empty.state, 'blocked');
  assert.equal(empty.reason, 'export_mismatch');
});

test('requires every populated class even if missing memberships are all repeated in another class', async () => {
  const { fetcher } = populatedProvider({ rowsByClass: {
    [open]: [pair(openEntry, side(alice, 211), side(bob, 212))],
    [advanced]: [pair(advancedEntry, side(alice, 211), side(bob, 212))],
  }, totalPeople: 2, transform: withoutClassCounts });
  const report = await readRankedinHandoverEvidence(providerId, {
    allowRegisteredRoster: true, fetcher, rosterExport: { classes: [rosterExport.classes[1]] },
  });
  assert.equal(report.state, 'blocked');
  assert.equal(report.reason, 'export_mismatch');
  assert.equal(report.roster, undefined);
});

test('requires exact and unambiguous class names from all public RankedIn class lists', async () => {
  for (const changes of [
    { GetInfoAsync: data => { data.TournamentSidebarModel.Classes[1].Name = 'Different class'; } },
    { GetStandingsAsync: data => { delete data.Classes[1].Name; } },
    { GetPlayersTabAsync: data => { data[1].Name = 'Other class'; } },
    {
      GetInfoAsync: data => { data.TournamentSidebarModel.Classes[1].Name = classNames[0]; },
      GetStandingsAsync: data => { data.Classes[1].Name = classNames[0]; },
      GetPlayersTabAsync: data => { data[1].Name = classNames[0]; },
    },
  ]) {
    const { fetcher } = populatedProvider({ transform: (route, query, data) => {
      changes[route]?.(data);
      return withoutClassCounts(route, query, data);
    } });
    const result = await readRankedinHandoverEvidence(providerId, { allowRegisteredRoster: true, fetcher, rosterExport });
    assert.equal(result.reason, 'export_mismatch');
    assert.equal(result.roster, undefined);
  }
});

test('an export cannot override a malformed count, hidden roster or truncated page', async () => {
  for (const fields of [
    { TotalCount: 0 }, { totalCount: 2 }, { TotalCount: '01' }, { TotalCount: null }, { HasMore: null }, { HasNextPage: true },
    { IsTruncated: true }, { IsComplete: false }, { IsVisible: false }, { HasNotConfirmedParticipants: true },
  ]) {
    const { fetcher } = populatedProvider({ transform: (route, _query, data) => Response.json(route === 'GetPlayersForClassAsync'
      ? { ...data, ...fields } : data) });
    const result = await readRankedinHandoverEvidence(providerId, { allowRegisteredRoster: true, fetcher, rosterExport });
    assert.equal(result.state, 'blocked');
    assert.equal(result.reason, 'external_entries');
    assert.equal(result.roster, undefined);
  }
});

test('matches a guest from the export only with fresh guest profile evidence and verifies an omitted empty class', async () => {
  const exportWithGuest = { classes: [{ name: classNames[0], players: [guest, alice] }] };
  const options = { allowRegisteredRoster: true, rosterExport: exportWithGuest };
  const source = { rowsByClass: guestPairs, totalPeople: 2, transform: withoutClassCounts };
  const verified = populatedProvider({ ...source, profiles: officialProfiles });
  const result = await readRankedinHandoverEvidence(providerId, { ...options, fetcher: verified.fetcher });
  assert.equal(result.state, 'clear');
  assert.deepEqual(result.roster.classes[1], { classId: advanced, totalEntries: 0, entries: [] });
  assert.match(result.roster.classes[0].entries[0].guestIdentity, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(result), /F000000030/);
  assert.deepEqual(verified.reads, [alice, guest]);
  const denied = await readRankedinHandoverEvidence(providerId,
    { ...options, fetcher: populatedProvider(source).fetcher });
  assert.equal(denied.state, 'unavailable');
  assert.equal(denied.reason, 'source_unavailable');
  assert.equal(denied.roster, undefined);
});

test('checks the exact doubles pairings again even when all exported class members still match', async () => {
  const { fetcher } = populatedProvider({ rowsByClass: {
    [open]: [pair(openEntry, side(alice, 211), side(bob, 212)), pair('33', side(carol, 213), side(dan, 214))],
    [advanced]: [],
  }, totalPeople: 4, transform: (route, query, data, calls) => {
    if (route === 'GetPlayersForClassAsync' && query.tournamentClassId === open
        && calls.filter(([name, prior]) => name === route && prior.tournamentClassId === open).length === 2) {
      data.Participants = [pair(openEntry, side(alice, 211), side(carol, 213)), pair('33', side(bob, 212), side(dan, 214))];
    }
    return withoutClassCounts(route, query, data);
  } });
  const result = await readRankedinHandoverEvidence(providerId, {
    allowRegisteredRoster: true, fetcher, rosterExport: { classes: [{ name: classNames[0], players: [alice, bob, carol, dan] }] },
  });
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason, 'external_entries');
  assert.equal(result.roster, undefined);
});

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
