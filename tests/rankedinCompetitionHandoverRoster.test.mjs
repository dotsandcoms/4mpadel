import assert from 'node:assert/strict';
import test from 'node:test';
import { readRankedinHandoverGuestEvidence, readRankedinHandoverRoster } from '../supabase/functions/event-competition-handover/provider.mjs';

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
  assert.deepEqual(report, { providerId, checkedAt: report.checkedAt, state: 'ready', reason: null, reportedPeople: 3, knownPeople: 3, recoveredPeople: 0,
    coverage: 'verified', divisions: [
      { providerClassId: open, name: 'Open', reportedRows: 1, rows: [
        { providerEntryId: '1', playerA: alice, playerB: bob, matchable: true, issue: null, identityEvidence: null, guestReviewAvailable: false },
      ] },
      { providerClassId: advanced, name: 'Advanced', reportedRows: 1, rows: [
        { providerEntryId: '2', playerA: alice, playerB: carol, matchable: true, issue: null, identityEvidence: null, guestReviewAvailable: false },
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

function publicProfile(id, internalId, fields = {}) {
  return { IsFake: false, Id: internalId, Header: { PlayerId: internalId, RankedinId: id }, ...fields };
}

function identitySource({ feeds = { [open]: feed([
  entry(1, person(alice, { Id: 301 }), person(null, { Id: 302 })),
  entry(2, person(dan, { Id: 303 }), person(eva, { Id: 304 })),
]) }, profile = id => Response.json({ [alice]: publicProfile(alice, 301), [bob]: publicProfile(bob, 302),
  [carol]: publicProfile(carol, 999) }[id]) } = {}) {
  const { fetcher } = source({ people: 4, feeds });
  const profiles = [];
  return { profiles, fetcher(url, options) {
    if (url.pathname !== '/v1/player/playerprofileinfoasync') return fetcher(url, options);
    assert.equal(url.origin, 'https://api.rankedin.com');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    const id = url.searchParams.get('rankedinId');
    profiles.push(id);
    return profile(id);
  } };
}

const expectedSlot = { classId: open, entryId: '1', knownProviderId: alice, missingInternalId: '302' };
const scopedCandidates = (slots, ids) => slots.map(({ classId, entryId, missingInternalId }) =>
  ({ classId, entryId, missingInternalId, candidates: ids }));

test('recovers the missing canonical slot only from exact live profile proofs for both sides', async () => {
  const { fetcher, profiles } = identitySource();
  let checkTime;
  const report = await readRankedinHandoverRoster(providerId, { fetcher, findIdentityCandidates: (slots, checkedAt, signal) => {
    assert.deepEqual(slots, [expectedSlot]);
    assert.ok(signal);
    checkTime = checkedAt;
    return scopedCandidates(slots, [bob, carol]);
  } });
  assert.deepEqual(profiles, [alice, bob, carol]);
  assert.equal(report.checkedAt, checkTime);
  assert.equal(report.recoveredPeople, 1);
  assert.equal(report.knownPeople, 4);
  assert.equal(report.coverage, 'limited');
  assert.deepEqual(report.divisions[0].rows[0], {
    providerEntryId: '1', playerA: alice, playerB: bob, matchable: true, issue: null, identityEvidence: 'profile', guestReviewAvailable: false,
  });
  assert.doesNotMatch(JSON.stringify(report), /["\s:]30[1-4]\b|InternalId|knownProviderId/);
});

test('a mismatched hint, candidate ambiguity or failed live profile leaves the direct roster visible', async () => {
  const scenarios = [
    { hint: slots => [{ ...scopedCandidates(slots, [bob])[0], entryId: '2' }], fetched: [] },
    { hint: slots => scopedCandidates(slots, ['302']), fetched: [] },
    { hint: slots => scopedCandidates(slots, [bob]), profile: id => Response.json(publicProfile(id, id === alice ? 999 : 302)),
      fetched: [alice] },
    { hint: slots => scopedCandidates(slots, [bob]), profile: id => id === alice ? Response.json(publicProfile(alice, 301))
      : Response.json(publicProfile(bob, 302, { Header: { PlayerId: 999, RankedinId: bob } })), fetched: [alice, bob] },
    { hint: slots => scopedCandidates(slots, [bob]), profile: id => id === alice ? Response.json(publicProfile(alice, 301))
      : Response.json(publicProfile(bob, 302, { RankedInId: carol })), fetched: [alice, bob] },
    { hint: slots => scopedCandidates(slots, [bob]), profile: id => id === alice ? Response.json(publicProfile(alice, 301))
      : Response.json(publicProfile(bob, 302, { IsFake: true })), fetched: [alice, bob] },
    { hint: slots => scopedCandidates(slots, [bob, carol]), profile: id => Response.json(publicProfile(id, id === alice ? 301 : 302)),
      fetched: [alice, bob, carol] },
    { hint: slots => scopedCandidates(slots, [bob, carol]), profile: id => id === carol ? new Response(null, { status: 503 })
      : Response.json(publicProfile(id, id === alice ? 301 : 302)), fetched: [alice, bob, carol] },
  ];
  for (const { hint, profile, fetched } of scenarios) {
    const { fetcher, profiles } = identitySource({ profile });
    const report = await readRankedinHandoverRoster(providerId, { fetcher, findIdentityCandidates: hint });
    assert.equal(report.state, 'ready');
    assert.equal(report.recoveredPeople, 0);
    assert.equal(report.divisions[0].rows[0].issue, 'missing_player');
    assert.equal(report.divisions[0].rows[1].matchable, true);
    assert.deepEqual(profiles, fetched);
  }
});

test('duplicate numeric slots and hidden, withdrawn, unconfirmed or wholly unidentified entries never request proof', async () => {
  const { fetcher, profiles } = identitySource({ feeds: { [open]: feed([
    entry(1, person(alice, { Id: 301 }), person(null, { Id: 302 })),
    entry(2, person(bob, { Id: 303 }), person(null, { Id: 302 })),
    entry(3, person(carol, { Id: 305 }), person(null, { Id: 306, IsPrivate: true })),
    entry(4, person(dan, { Id: 307 }), person(null, { Id: 308, HasAccepted: false })),
    entry(5, person(eva, { Id: 309 }), person(null, { Id: 310 }), { HasCancelation: true }),
    entry(6, person(null, { Id: 311 }), person(null, { Id: 312 })),
  ]) } });
  let lookup = false;
  const report = await readRankedinHandoverRoster(providerId, { fetcher, findIdentityCandidates: () => { lookup = true; } });
  assert.equal(lookup, false);
  assert.deepEqual(profiles, []);
  assert.equal(report.recoveredPeople, 0);
  assert.equal(report.divisions[0].rows.length, 6);
});

test('bounds candidate requests and refuses recovery when a proved provider identity already appears in the same class', async () => {
  const rows = Array.from({ length: 18 }, (_, index) => entry(index + 1,
    person('R' + String(index + 500).padStart(9, '0'), { Id: 701 + index }), person(null, { Id: 801 + index })));
  const capped = identitySource({ feeds: { [open]: feed(rows) } });
  let requested = 0;
  await readRankedinHandoverRoster(providerId, { ...capped, findIdentityCandidates: slots => {
    requested = slots.length;
    return scopedCandidates(slots, []);
  } });
  assert.equal(requested, 16);
  assert.deepEqual(capped.profiles, []);

  const used = identitySource({ feeds: { [open]: feed([
    entry(1, person(alice, { Id: 301 }), person(null, { Id: 302 })),
    entry(2, person(bob, { Id: 888 }), person(carol, { Id: 889 })),
  ]) } });
  const report = await readRankedinHandoverRoster(providerId, { ...used, findIdentityCandidates: slots => scopedCandidates(slots, [bob]) });
  assert.deepEqual(used.profiles, [alice, bob]);
  assert.equal(report.recoveredPeople, 0);
  assert.equal(report.divisions[0].rows[0].matchable, false);
  assert.equal(report.divisions[0].rows[1].matchable, true);
});

const guest = 'F000000101';
const otherGuest = 'F000000102';
const guestTarget = { classId: open, entryId: '1' };
const guestSlot = (fields = {}) => person(guest, { Id: 902, PlayerUrl: `/en/player/${guest}`, ...fields });
const guestPair = () => entry(1, person(alice, { Id: 901 }), guestSlot());

function guestProfile(fields = {}) {
  return { IsFake: true, Id: 902, Header: { PlayerId: 0, RankedinId: guest }, ...fields };
}

function guestSource({ rows = [guestPair()], rosterFlags = {}, profile, change } = {}) {
  const transport = source({ people: 2, feeds: { [open]: feed(rows, rosterFlags) }, change });
  const profileReads = [];
  const fetcher = async (url, options) => {
    if (url.pathname !== '/v1/player/playerprofileinfoasync') return transport.fetcher(url, options);
    assert.equal(url.origin, 'https://api.rankedin.com');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    const id = url.searchParams.get('rankedinId');
    profileReads.push(id);
    if (profile) return profile(id);
    return Response.json(id === alice ? publicProfile(alice, 901) : guestProfile());
  };
  return { fetcher, profileReads, calls: transport.calls };
}

test('exposes only an exact review badge and a scoped guest proof digest while withholding raw guest data', async () => {
  const { fetcher, profileReads, calls } = guestSource();
  const roster = await readRankedinHandoverRoster(providerId, { fetcher });
  assert.equal(roster.divisions[0].rows[0].guestReviewAvailable, true);
  assert.equal(roster.divisions[0].rows[0].playerB, null);
  assert.equal(roster.divisions[0].rows[0].matchable, false);
  assert.deepEqual(profileReads, []);
  assert.doesNotMatch(JSON.stringify(roster), /F000000101|Private fixture person|[":](?:901|902)(?=[,}"])/);

  const proof = await readRankedinHandoverGuestEvidence(providerId, { ...guestTarget, fetcher });
  assert.deepEqual(proof, { providerId, ...guestTarget, knownProviderId: alice, sourceProof: proof.sourceProof, checkedAt: proof.checkedAt });
  assert.match(proof.sourceProof, /^[a-f0-9]{64}$/);
  assert.equal(new Date(proof.checkedAt).toISOString(), proof.checkedAt);
  assert.doesNotMatch(JSON.stringify(proof), /F000000101|Private fixture person|knownInternalId|missingInternalId/);
  assert.deepEqual(profileReads, [alice, guest]);
  assert.equal(calls.filter(([route]) => route === 'GetPlayersForClassAsync').length, 3);
  const repeated = await readRankedinHandoverGuestEvidence(providerId, { ...guestTarget, fetcher });
  assert.equal(repeated.sourceProof, proof.sourceProof);

  const reversed = guestSource({ rows: [entry(1, guestSlot(), person(alice, { Id: 901 }))] });
  const reverseProof = await readRankedinHandoverGuestEvidence(providerId, { ...guestTarget, fetcher: reversed.fetcher });
  assert.notEqual(reverseProof.sourceProof, proof.sourceProof);
});

test('withholds guest review for ambiguous membership, absent acceptance, hidden rows and partial pages', async () => {
  const cases = [
    { rows: [entry(1, person(alice, { Id: 901 }), guestSlot({ HasAccepted: undefined }))] },
    { rows: [entry(1, person(alice, { Id: 901 }), guestSlot({ HasAccepted: false }))] },
    { rows: [entry(1, person(alice, { Id: 901 }), guestSlot({ IsPrivate: true }))] },
    { rows: [entry(1, person(alice, { Id: 901 }), guestSlot(), { HasCancellation: true })] },
    { rows: [entry(1, person(alice, { Id: 901 }), guestSlot({ PlayerUrl: `/en/player/${otherGuest}` }))] },
    { rows: [entry(1, person(alice, { Id: 901, PlayerUrl: `/en/player/${otherGuest}` }), guestSlot())] },
    { rows: [guestPair(), entry(2, person(bob, { Id: 903 }), guestSlot({ Id: 904 }))] },
    { rows: [guestPair(), entry(2, person(bob, { Id: 903 }), person(carol, { Id: 902 }))] },
    { rows: [guestPair(), entry(1, person(bob, { Id: 903 }), guestSlot({ Id: 904, RankedinId: otherGuest, PlayerUrl: null }))] },
    { rosterFlags: { HasNextPage: true } },
    { rosterFlags: { TotalCount: 2 } },
  ];
  for (const options of cases) {
    const { fetcher, profileReads } = guestSource(options);
    const roster = await readRankedinHandoverRoster(providerId, { fetcher });
    assert.equal(roster.divisions[0].rows[0].guestReviewAvailable, false);
    const proof = await readRankedinHandoverGuestEvidence(providerId, { ...guestTarget, fetcher });
    assert.equal(proof, null);
    assert.deepEqual(profileReads, []);
  }
});

test('rejects foreign, fake-status and contradictory profile aliases and an entry that changes during proof', async () => {
  const foreignProfiles = [
    guestProfile({ IsFake: false }),
    guestProfile({ Id: 999 }),
    guestProfile({ Header: { PlayerId: 902 } }),
    guestProfile({ Header: { PlayerId: 902, RankedinId: otherGuest } }),
    guestProfile({ Header: { PlayerId: 999, RankedinId: guest } }),
    guestProfile({ RankedinId: otherGuest }),
  ];
  for (const fake of foreignProfiles) {
    const transport = guestSource({ profile: id => Response.json(id === alice ? publicProfile(alice, 901) : fake) });
    assert.equal(await readRankedinHandoverGuestEvidence(providerId, { ...guestTarget, fetcher: transport.fetcher }), null);
  }
  const absentAlias = guestSource({ profile: id => Response.json(id === alice ? publicProfile(alice, 901)
    : guestProfile({ Header: { RankedinId: guest } })) });
  assert.ok(await readRankedinHandoverGuestEvidence(providerId, { ...guestTarget, fetcher: absentAlias.fetcher }));

  const changing = guestSource({ change: (route, _query, data, calls) => {
    if (route === 'GetPlayersForClassAsync' && calls.filter(([name]) => name === route).length === 2) {
      data.Participants[0].Participant.SecondPlayer = guestSlot({ RankedinId: otherGuest, PlayerUrl: null });
    }
    return Response.json(data);
  } });
  assert.equal(await readRankedinHandoverGuestEvidence(providerId, { ...guestTarget, fetcher: changing.fetcher }), null);
  assert.deepEqual(changing.profileReads, [alice, guest]);
  assert.equal(await readRankedinHandoverGuestEvidence(providerId, { ...guestTarget, classId: '../player', fetcher: changing.fetcher }), null);
  assert.equal(await readRankedinHandoverGuestEvidence(providerId, { ...guestTarget, entryId: '999', fetcher: changing.fetcher }), null);
  assert.deepEqual(changing.profileReads, [alice, guest]);
});
