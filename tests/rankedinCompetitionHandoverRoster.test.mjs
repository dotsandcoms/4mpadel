import assert from 'node:assert/strict';
import test from 'node:test';
import { readRankedinHandoverRoster } from '../supabase/functions/event-competition-handover/provider.mjs';

const providerId = '76918';
const open = '183267';
const advanced = '183268';
const alice = 'R000000001';
const bob = 'R000000002';
const carol = 'R000000003';
const dan = 'R000000004';
const eva = 'R000000005';
const frank = 'R000000006';
const grace = 'R000000007';
const hugo = 'R000000008';

function person(id, fields = {}) {
  return { RankedinId: id, HasAccepted: true, Name: 'Private fixture person', Orders: [{ Receipt: 'Fixture receipt' }], ...fields };
}

function entry(id, first, second, extras = {}) {
  return { Participant: { TournamentPlayerId: id, EventParticipantId: 0, ParticipantsCount: 0,
    FirstPlayer: first, SecondPlayer: second, DoublesPaidSum: 100, ...extras } };
}

function feed(rows, extra = {}) {
  return { ParticipantType: 4, Participants: rows, Teams: [], HasNotConfirmedParticipants: false,
    HasInvalidLicenseParticipants: false, ...extra };
}

function source({ people = 3, feeds = {
  [open]: feed([entry(1, person(alice), person(bob))], { TotalCount: 1 }),
  [advanced]: feed([entry(2, person(alice), person(null, { PlayerUrl: `/en/player/${carol}` }))], { totalCount: '1' }),
}, change = (_route, _query, result) => Response.json(result) } = {}) {
  const classes = Object.keys(feeds).map((Id, index) => ({ Id: Number(Id), Name: index ? 'Advanced' : 'Open', ParticipantsType: 4 }));
  const calls = [];
  const fetcher = async (url, options) => {
    assert.equal(url.origin, 'https://api.rankedin.com');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal);
    const route = url.pathname.split('/').at(-1);
    const params = Object.fromEntries(url.searchParams);
    assert.equal(params.id ?? params.tournamentId, providerId);
    calls.push([route, params]);
    const fixtures = {
      GetInfoAsync: { TournamentSidebarModel: { TournamentId: Number(providerId), TotalUniquePersonsInTournament: people, Classes: classes } },
      GetStandingsAsync: { TournamentId: Number(providerId), Classes: classes },
      GetPlayersTabAsync: classes,
      GetPlayersForClassAsync: feeds[params.tournamentClassId],
    };
    assert.ok(fixtures[route]);
    return change(route, params, structuredClone(fixtures[route]), calls);
  };
  return { fetcher, calls };
}

test('normalizes exact class entries and pairs, cross-checks explicit totals, and omits personal and payment fields', async () => {
  const { fetcher, calls } = source();
  const report = await readRankedinHandoverRoster(providerId, { fetcher });
  assert.deepEqual(report, { providerId, checkedAt: report.checkedAt, state: 'ready', reason: null, reportedPeople: 3, knownPeople: 3,
    coverage: 'verified', divisions: [
      { providerClassId: open, name: 'Open', reportedRows: 1, rows: [
        { providerEntryId: '1', playerA: alice, playerB: bob, matchable: true, issue: null },
      ] },
      { providerClassId: advanced, name: 'Advanced', reportedRows: 1, rows: [
        { providerEntryId: '2', playerA: alice, playerB: carol, matchable: true, issue: null },
      ] },
    ] });
  assert.equal(new Date(report.checkedAt).toISOString(), report.checkedAt);
  assert.doesNotMatch(JSON.stringify(report), /receipt|Private fixture person|paid/i);
  assert.deepEqual(calls.filter(([route]) => route === 'GetPlayersForClassAsync').map(([, params]) => params), [
    { tournamentId: providerId, tournamentClassId: open, language: 'en' },
    { tournamentId: providerId, tournamentClassId: advanced, language: 'en' },
  ]);
  assert.equal(calls.filter(([route]) => route === 'GetInfoAsync').length, 2);
});

test('retains unknown, contradictory and withdrawn entries with exact review issues', async () => {
  const { fetcher } = source({ people: 8, feeds: {
    [open]: feed([
      entry(1, person(alice), person(bob)),
      entry(2, person(carol), person(null)),
      entry(3, person(dan), person(eva, { PlayerUrl: `https://www.rankedin.com/en/player/${frank}` })),
      entry(4, person(grace), person(hugo), { HasCancelation: true }),
      null,
      entry(0, person('R000000050'), person('R000000051')),
      entry(6, person('R000000060'), person('R000000061', { HasAccepted: false })),
    ]),
  } });
  const report = await readRankedinHandoverRoster(providerId, { fetcher });
  assert.equal(report.state, 'ready');
  assert.equal(report.coverage, 'limited');
  assert.equal(report.divisions[0].reportedRows, null);
  assert.deepEqual(report.divisions[0].rows.map(row => [row.providerEntryId, row.matchable, row.issue]), [
    ['1', true, null], ['2', false, 'missing_player'], ['3', false, 'conflicting_player_link'], ['4', false, 'withdrawn'],
    [null, false, 'invalid_row'], [null, false, 'missing_entry_id'], ['6', false, 'unconfirmed_player'],
  ]);
  assert.equal(report.divisions[0].rows[2].playerB, null);
});

test('flags duplicate exact source records and repeated member identities within one division', async () => {
  const { fetcher } = source({ people: 6, feeds: {
    [open]: feed([
      entry(1, person(alice), person(bob)), entry(1, person(carol), person(dan)),
      entry(2, person(eva), person(frank)), entry(3, person(eva), person(frank)),
    ], { TotalCount: 4 }),
  } });
  const report = await readRankedinHandoverRoster(providerId, { fetcher });
  assert.equal(report.coverage, 'limited');
  assert.deepEqual(report.divisions[0].rows.map(row => [row.providerEntryId, row.matchable, row.issue]), [
    ['1', false, 'duplicate_entry_id'], ['1', false, 'duplicate_entry_id'],
    ['2', false, 'duplicate_membership'], ['3', false, 'duplicate_membership'],
  ]);
});

test('compares the Participants and Teams views of the same exact entries and refuses contradictory feeds', async () => {
  const roster = feed([entry(1, person(alice), person(bob))], {
    Teams: [{ TeamId: 1, Players: [person(bob), person(alice)] }], TotalCount: 1,
  });
  const mirrored = source({ people: 2, feeds: { [open]: roster } });
  const report = await readRankedinHandoverRoster(providerId, mirrored);
  assert.equal(report.coverage, 'verified');
  assert.equal(report.divisions[0].rows.length, 1);

  const conflicting = source({ people: 2, feeds: { [open]: { ...roster, Teams: [{ TeamId: 1, Players: [person(bob), person(carol)] }] } } });
  const issue = await readRankedinHandoverRoster(providerId, conflicting);
  assert.equal(issue.state, 'unavailable');
  assert.equal(issue.reason, 'evidence_incomplete');
  assert.equal(issue.divisions.length, 0);
});

test('does not promote aggregate people or an incomplete response to complete per-class coverage', async () => {
  for (const metadata of [{}, { TotalCount: 2 }, { TotalCount: 1, HasNextPage: true }, { TotalCount: 1, totalCount: 4 }]) {
    const { fetcher } = source({ people: 2, feeds: {
      [open]: feed([entry(1, person(alice), person(bob))], metadata),
    } });
    const report = await readRankedinHandoverRoster(providerId, { fetcher });
    assert.equal(report.state, 'ready');
    assert.equal(report.coverage, 'limited');
    assert.equal(report.divisions[0].rows[0].matchable, true);
  }
});

test('refuses withheld, foreign, changed and unauthoritative snapshots without returning source rows', async () => {
  const scenarios = [
    ['GetPlayersForClassAsync', data => ({ ...data, AreParticipantsPublished: false }), 'evidence_incomplete'],
    ['GetPlayersForClassAsync', data => ({ ...data, TournamentClassId: 1 }), 'identity_unverified'],
    ['GetPlayersForClassAsync', data => ({ ...data, Participants: null }), 'evidence_incomplete'],
    ['GetStandingsAsync', data => ({ ...data, TournamentId: 1 }), 'identity_unverified'],
    ['GetPlayersTabAsync', data => data.slice(1), 'evidence_incomplete'],
    ['GetPlayersTabAsync', data => [{ ...data[0], TournamentId: 1 }, ...data.slice(1)], 'identity_unverified'],
    ['GetInfoAsync', (data, calls) => calls.filter(([route]) => route === 'GetInfoAsync').length === 1 ? data : ({
      TournamentSidebarModel: { ...data.TournamentSidebarModel, TotalUniquePersonsInTournament: 7 },
    }), 'evidence_incomplete'],
  ];
  for (const [target, transform, reason] of scenarios) {
    const { fetcher } = source({ change: (route, _query, data, calls) => Response.json(route === target ? transform(data, calls) : data) });
    const report = await readRankedinHandoverRoster(providerId, { fetcher });
    assert.equal(report.state, 'unavailable');
    assert.equal(report.reason, reason);
    assert.deepEqual(report.divisions, []);
  }
  const { fetcher, calls } = source();
  assert.equal((await readRankedinHandoverRoster('76918&before=other', { fetcher })).providerId, null);
  assert.equal((await readRankedinHandoverRoster(providerId, { fetcher, signal: AbortSignal.abort() })).reason, 'source_unavailable');
  assert.equal(calls.length, 0);
});
