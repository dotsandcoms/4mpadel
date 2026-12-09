const api = 'https://api.rankedin.com/v1/tournament/';
const maxBytes = 512 * 1024;
const maxDivisions = 24;
const maxResultFeeds = 24;
const maxRosterRows = 2000;
const maxIdentityRows = 16;
const maxGuestProfiles = 48;
const requestConcurrency = 4;
const checkTimeoutMs = 16_000;
const classSetupTimeoutMs = 22_000;
const identityTimeoutMs = 7_000;
const rosterCountKeys = ['TotalCount', 'totalCount'];

class EvidenceIssue extends Error {
  constructor(reason, state = 'unavailable') {
    super(reason);
    this.reason = reason;
    this.state = state;
  }
}

const incomplete = () => { throw new EvidenceIssue('evidence_incomplete'); };
const block = reason => { throw new EvidenceIssue(reason, 'blocked'); };

function exactId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  const id = String(value);
  return /^[1-9]\d{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807') ? id : null;
}

function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) incomplete();
  return value;
}

function list(value) {
  if (!Array.isArray(value)) incomplete();
  return value;
}

function flag(value) {
  if (typeof value !== 'boolean') incomplete();
  return value;
}

function sourceDate(value) {
  if (typeof value !== 'string') incomplete();
  const parsed = /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : value + 'Z';
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(parsed)) incomplete();
  const epoch = Date.parse(parsed);
  if (!Number.isFinite(epoch)) incomplete();
  return epoch;
}

function identifiedRows(value, limit) {
  const rows = list(value);
  if (rows.length > limit) incomplete();
  const result = new Map();
  for (const item of rows) {
    const id = exactId(record(item).Id);
    if (!id || result.has(id)) incomplete();
    result.set(id, item);
  }
  return result;
}

function sameScope(expected, actual) {
  if (expected.size !== actual.size || [...expected.keys()].some(id => !actual.has(id))) incomplete();
}

function verifyScope(payload, tournamentId, classId) {
  if (payload.TournamentId != null && exactId(payload.TournamentId) !== tournamentId
      || classId && [payload.TournamentClassId, payload.ClassId].some(id => id != null && exactId(id) !== classId)) {
    throw new EvidenceIssue('identity_unverified');
  }
}

function requireCompleteEmpty(payload) {
  if (['TotalCount', 'totalCount'].some(key => Object.hasOwn(payload, key) && payload[key] !== 0 && payload[key] !== '0')
      || ['HasMore', 'hasMore'].some(key => Object.hasOwn(payload, key) && payload[key] !== false)) incomplete();
}

async function readJson(fetcher, route, parameters, signal) {
  const url = new URL(route, api);
  for (const [field, value] of Object.entries(parameters)) url.searchParams.set(field, value);
  signal.throwIfAborted();
  const response = await fetcher(url, { signal, redirect: 'error', cache: 'no-store', credentials: 'omit',
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' } });
  if (response.status !== 200 || response.redirected || Number(response.headers.get('Age') ?? 0) !== 0 || !response.body) {
    throw new EvidenceIssue('source_unavailable');
  }
  const reader = response.body.getReader();
  const fragments = [];
  let bytes = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) incomplete();
      fragments.push(decoder.decode(value, { stream: true }));
    }
    fragments.push(decoder.decode());
    return JSON.parse(fragments.join(''));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError && !signal.aborted) incomplete();
    throw error;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function withRankedinSource(fetcher, signal, read, timeoutMs = checkTimeoutMs) {
  const controller = new AbortController();
  const deadline = AbortSignal.timeout(timeoutMs);
  const requestSignal = AbortSignal.any(signal ? [deadline, controller.signal, signal] : [deadline, controller.signal]);
  try {
    const result = await read((route, parameters) => readJson(fetcher, route, parameters, requestSignal));
    requestSignal.throwIfAborted();
    return result;
  } finally {
    controller.abort();
  }
}

async function readTournamentContext(get, providerId) {
  const [info, standings] = await Promise.all([
    get('GetInfoAsync', { id: providerId, language: 'en' }),
    get('GetStandingsAsync', { id: providerId }),
  ]);
  const summary = record(info?.TournamentSidebarModel);
  if (exactId(summary.TournamentId) !== providerId || exactId(standings?.TournamentId) !== providerId) {
    throw new EvidenceIssue('identity_unverified');
  }
  return { summary, standings };
}

// RankedIn's public Join page uses this official state catalog. ClosingDate is
// the organiser's advertised date and does not close signup. The per-class
// flags require a player session, so external handover needs the global state.
async function readRegistrationStates(get) {
  const model = await get('../nomenclature/GetLayoutNomenclatures', {}).catch(() => null);
  const { Upcoming, SignupClosed } = model?.EventStates ?? {};
  const reverse = model?.EventStatesReversed;
  if (!Number.isSafeInteger(Upcoming) || Upcoming < 1 || !Number.isSafeInteger(SignupClosed) || SignupClosed < 1
      || Upcoming === SignupClosed || reverse?.[Upcoming] !== 'Upcoming' || reverse?.[SignupClosed] !== 'SignupClosed') {
    throw new EvidenceIssue('registration_unverified');
  }
  return { Upcoming, SignupClosed };
}

async function requireClosedSignIn(get, providerId, registrationState, states) {
  const join = await get('GetJoinTournamentAsync/', { tournamentId: providerId }).catch(() => null);
  const eventId = exactId(join?.Id);
  if (eventId && eventId !== providerId) throw new EvidenceIssue('identity_unverified');
  if (eventId !== providerId || join.HasClasses !== true || join.EventState !== registrationState) {
    throw new EvidenceIssue('registration_unverified');
  }
  verifyScope(join, providerId);
  if (registrationState === states.Upcoming) block('registration_open');
  if (registrationState !== states.SignupClosed) throw new EvidenceIssue('registration_unverified');
}

function rosterScope(summary, standings, matchExportNames = false) {
  const classes = identifiedRows(summary.Classes, maxDivisions);
  const divisions = identifiedRows(standings.Classes, maxDivisions);
  sameScope(classes, divisions);
  if (!divisions.size || [...divisions.values()].some(row => !Number.isInteger(row.ParticipantsType))) incomplete();
  if (matchExportNames) {
    const names = new Set();
    for (const [id, division] of divisions) {
      const name = rosterClassName(division.Name);
      if (!name || names.has(name) || rosterClassName(classes.get(id).Name) !== name) block('export_mismatch');
      names.add(name);
    }
  }
  return divisions;
}

function reportedPeople(summary) {
  const people = summary.TotalUniquePersonsInTournament;
  if (!Number.isSafeInteger(people) || people < 0) incomplete();
  return people;
}

function prePlayStart(summary, standings) {
  if (flag(standings.IsFinished)) block('results_exist');
  if (flag(standings.IsActive)) block('source_started');
  const start = sourceDate(summary.StartDate);
  if (start <= Date.now()) block('source_started');
  return start;
}

function resultRankingScope(summary, standings, divisions) {
  const rankings = identifiedRows(standings.Rankings, maxResultFeeds);
  sameScope(rankings, identifiedRows(summary.Rankings, maxResultFeeds));
  if (divisions.size * Math.max(1, rankings.size) > maxResultFeeds) incomplete();
  return rankings;
}

async function readMetadata(get, providerId, allowRegisteredRoster, matchExportNames) {
  const { summary, standings } = await readTournamentContext(get, providerId);
  const start = prePlayStart(summary, standings);
  const people = reportedPeople(summary);
  if (people > 0 && allowRegisteredRoster !== true) block('external_entries');
  const divisions = rosterScope(summary, standings, matchExportNames);
  const rankings = resultRankingScope(summary, standings, divisions);
  return { divisions, rankings, start, people, registrationState: summary.EventState };
}

async function readPublicationState(get, providerId, divisions) {
  const matchParameters = { Id: providerId, LanguageCode: 'en', IsReadonly: 'true' };
  const [classes, upcoming, finished] = await Promise.all([
    get('GetClassesAndDrawNamesAsync/', { tournamentId: providerId }),
    get('GetMatchesSectionAsync', { ...matchParameters, isFinished: 'false' }),
    get('GetMatchesSectionAsync', { ...matchParameters, isFinished: 'true' }),
  ]);
  const classDraws = identifiedRows(classes, maxDivisions);
  sameScope(divisions, classDraws);
  for (const item of classDraws.values()) {
    verifyScope(item, providerId);
    if (flag(item.IsPublished)) block('draw_published');
    if (flag(item.ShowDraws) || list(item.TournamentDraws).length) block('draw_exists');
  }
  for (const data of [upcoming, finished]) {
    const schedule = record(data);
    verifyScope(schedule, providerId);
    const matchRows = list(schedule.Matches);
    if (matchRows.some(row => row?.MatchResult?.IsPlayed === true || exactId(row?.MatchResult?.WinnerParticipantId))) block('results_exist');
    if (flag(schedule.AreMatchesPublished) || flag(schedule.IsSchedulePublished) || flag(schedule.AnyLineUpPublication)
        || matchRows.length) block('schedule_exists');
    requireCompleteEmpty(schedule);
  }
}

async function readClassRosterFeed(get, providerId, classId, division) {
  const roster = record(await get('GetPlayersForClassAsync', {
    tournamentId: providerId, tournamentClassId: classId, language: 'en',
  }));
  verifyScope(roster, providerId, classId);
  if (roster.ParticipantType !== division.ParticipantsType) incomplete();
  return roster;
}

async function readClassRoster(get, providerId, classId, division) {
  const roster = await readClassRosterFeed(get, providerId, classId, division);
  if (list(roster.Participants).length || list(roster.Teams).length
      || flag(roster.HasNotConfirmedParticipants) || flag(roster.HasInvalidLicenseParticipants)) block('external_entries');
  if (roster.AreParticipantsPublished === false || roster.IsPublished === false) incomplete();
  requireCompleteEmpty(roster);
}

async function readClassResults(get, providerId, classId, rankingId) {
  const result = record(await get('GetResultsAsync', { tournamentId: providerId, classId, rankingId, language: 'en' }));
  verifyScope(result, providerId, classId);
  if (result.RankingId != null && String(result.RankingId) !== rankingId) throw new EvidenceIssue('identity_unverified');
  if (list(result.Data).length) block('results_exist');
  if (result.CanEdit !== false || result.IsPublished === false) incomplete();
  requireCompleteEmpty(result);
}

async function checkResultFeeds(get, providerId, divisions, rankings, { emptyRoster }) {
  const rankingIds = rankings.size ? [...rankings.keys()] : ['0'];
  const checks = [];
  for (const [classId, division] of divisions) {
    if (emptyRoster) checks.push(() => readClassRoster(get, providerId, classId, division));
    for (const rankingId of rankingIds) checks.push(() => readClassResults(get, providerId, classId, rankingId));
  }
  for (let i = 0; i < checks.length; i += requestConcurrency) {
    await Promise.all(checks.slice(i, i + requestConcurrency).map(check => check()));
  }
}

async function readRosterClasses(get, providerId) {
  return identifiedRows(await get('GetPlayersTabAsync', { id: providerId, language: 'en' }), maxDivisions);
}

function verifyRosterClassScope(rosterClasses, providerId, divisions, matchExportNames) {
  sameScope(divisions, rosterClasses);
  for (const [classId, division] of divisions) {
    verifyScope(division, providerId, classId);
    verifyScope(rosterClasses.get(classId), providerId, classId);
    if (matchExportNames && rosterClassName(division.Name) !== rosterClassName(rosterClasses.get(classId).Name)) {
      block('export_mismatch');
    }
  }
}

async function checkRosterClassScope(get, providerId, divisions, matchExportNames) {
  verifyRosterClassScope(await readRosterClasses(get, providerId), providerId, divisions, matchExportNames);
}

async function readClassSetupRules(get) {
  const catalog = record(await get('../nomenclature/GetLayoutNomenclatures', {}));
  const states = ['Upcoming', 'Canceled', 'Active', 'Finished', 'SignupClosed', 'GeneratingMatches', 'MatchesGenerated'];
  const stateName = new Map(states.map(name => [catalog.EventStates?.[name], name]));
  const doubles = catalog.ParticipantType?.Doubles;
  if (!Number.isSafeInteger(doubles) || doubles < 1 || catalog.ParticipantTypeDescriptions?.[doubles]?.name !== 'Doubles'
      || stateName.size !== states.length || [...stateName].some(([id, name]) =>
        !Number.isSafeInteger(id) || id < 1 || catalog.EventStatesReversed?.[id] !== name)) incomplete();
  const participantTypes = new Set(Object.values(catalog.ParticipantType).filter(type => Number.isSafeInteger(type) && type > 0));
  return { stateName, doubles, participantTypes };
}

async function readClassSetupSnapshot(get, providerId, rulesPromise) {
  const [{ summary, standings }, rosterClasses, rules] = await Promise.all([
    readTournamentContext(get, providerId),
    readRosterClasses(get, providerId),
    rulesPromise,
  ]);
  const start = prePlayStart(summary, standings);
  const state = rules.stateName.get(summary.EventState);
  if (state === 'Canceled') block('source_canceled');
  if (state === 'Active') block('source_started');
  if (state === 'Finished') block('results_exist');
  if (!state) incomplete();
  const divisions = rosterScope(summary, standings);
  const rankings = resultRankingScope(summary, standings, divisions);
  const infoClasses = identifiedRows(summary.Classes, maxDivisions);
  verifyRosterClassScope(rosterClasses, providerId, divisions, false);
  const names = new Map();
  for (const [id, division] of divisions) {
    const info = infoClasses.get(id);
    const roster = rosterClasses.get(id);
    verifyScope(info, providerId, id);
    const type = division.ParticipantsType;
    const otherTypes = [info.ParticipantsType, info.ParticipantType, division.ParticipantType, roster.ParticipantsType, roster.ParticipantType];
    const name = rosterClassName(division.Name);
    if (!rules.participantTypes.has(type) || otherTypes.some(value => value != null && value !== type)
        || !name || rosterClassName(info.Name) !== name || rosterClassName(roster.Name) !== name) incomplete();
    if (type !== rules.doubles) block('unsupported_class_type');
    names.set(id, name);
  }
  return { divisions, rankings, start, state, names };
}

async function checkClassSetupPublication(get, providerId, snapshot) {
  if (snapshot.state === 'GeneratingMatches' || snapshot.state === 'MatchesGenerated') {
    await readPublicationState(get, providerId, snapshot.divisions);
    block('draw_exists');
  }
  const checks = await Promise.allSettled([
    readPublicationState(get, providerId, snapshot.divisions),
    checkResultFeeds(get, providerId, snapshot.divisions, snapshot.rankings, { emptyRoster: false }),
  ]);
  for (const check of checks) {
    if (check.status === 'rejected') throw check.reason;
  }
}

/** Read the exact pre-play doubles classes without checking participant records or requiring signup closure. */
export async function readRankedinClassSetupEvidence(providerId, { fetcher = fetch, signal } = {}) {
  const receipt = (state, reason, id = providerId) => ({ providerId: id, checkedAt: new Date().toISOString(), state, reason });
  if (typeof providerId !== 'string' || !exactId(providerId)) return receipt('unavailable', 'identity_unverified', null);
  try {
    const classes = await withRankedinSource(fetcher, signal, async get => {
      const rules = readClassSetupRules(get);
      const first = await readClassSetupSnapshot(get, providerId, rules);
      await checkClassSetupPublication(get, providerId, first);
      const final = await readClassSetupSnapshot(get, providerId, rules);
      sameScope(first.names, final.names);
      sameScope(first.rankings, final.rankings);
      if (first.start !== final.start || [...first.names].some(([id, name]) => final.names.get(id) !== name)) incomplete();
      await checkClassSetupPublication(get, providerId, final);
      if (final.start <= Date.now()) block('source_started');
      return [...final.names].map(([classId, name]) => ({ classId, name }));
    }, classSetupTimeoutMs);
    return { ...receipt('ready', null), classes };
  } catch (error) {
    return error instanceof EvidenceIssue ? receipt(error.state, error.reason) : receipt('unavailable', 'source_unavailable');
  }
}

/** Confirm public evidence for an exact tournament, with the provider read again at handover. */
export async function readRankedinHandoverEvidence(providerId, {
  fetcher = fetch, signal, allowRegisteredRoster = false, rosterExport, requireClosedRegistration = false, includeReceiptMembers = false,
} = {}) {
  const receipt = (state, reason, id = providerId) => ({ state, reason, providerId: id, checkedAt: new Date().toISOString() });
  if (typeof providerId !== 'string' || !exactId(providerId)) return receipt('unavailable', 'identity_unverified', null);

  try {
    const exportMembership = readExportMembership(rosterExport);
    const matchExportNames = exportMembership !== null || includeReceiptMembers;
    const proof = await withRankedinSource(fetcher, signal, async get => {
      const states = requireClosedRegistration ? await readRegistrationStates(get) : null;
      const { divisions, rankings, start, people, registrationState } = await readMetadata(
        get, providerId, allowRegisteredRoster, matchExportNames);
      if (states) await requireClosedSignIn(get, providerId, registrationState, states);
      await readPublicationState(get, providerId, divisions);
      await checkRosterClassScope(get, providerId, divisions, matchExportNames);
      const populated = people > 0;
      if (!populated && exportMembership) block('export_mismatch');
      const expectedRoster = populated ? await readExactPopulatedRoster(get, providerId, divisions, people, exportMembership) : null;
      await checkResultFeeds(get, providerId, divisions, rankings, { emptyRoster: !populated });
      const guestProofs = populated ? await verifyPopulatedGuests(get, providerId, expectedRoster) : null;
      const final = await readMetadata(get, providerId, allowRegisteredRoster, matchExportNames);
      sameScope(divisions, final.divisions);
      sameScope(rankings, final.rankings);
      if (final.people !== people) block('external_entries');
      if (final.start !== start || [...divisions].some(([id, row]) => final.divisions.get(id).ParticipantsType !== row.ParticipantsType)) {
        incomplete();
      }
      if (populated) {
        await checkRosterClassScope(get, providerId, final.divisions, matchExportNames);
        const finalRoster = await readExactPopulatedRoster(get, providerId, final.divisions, people, exportMembership);
        if (populatedRosterFingerprint(providerId, finalRoster, includeReceiptMembers)
            !== populatedRosterFingerprint(providerId, expectedRoster, includeReceiptMembers)) {
          block('external_entries');
        }
        await checkResultFeeds(get, providerId, final.divisions, rankings, { emptyRoster: false });
      }
      await readPublicationState(get, providerId, divisions);
      if (states) await requireClosedSignIn(get, providerId, final.registrationState, states);
      if (!populated) return {};
      return {
        roster: projectPopulatedRoster(people, expectedRoster, guestProofs),
        ...(includeReceiptMembers && { receiptMembers: projectReceiptMembers(expectedRoster) }),
      };
    });
    return {
      ...receipt('clear', null),
      ...(requireClosedRegistration ? { registrationClosed: true } : {}),
      ...proof,
    };
  } catch (error) {
    return error instanceof EvidenceIssue ? receipt(error.state, error.reason) : receipt('unavailable', 'source_unavailable');
  }
}

function publicPlayerId(value) {
  return typeof value === 'string' && /^R\d{9}$/i.test(value) && value.toUpperCase() !== 'R000000000'
    ? value.toUpperCase() : null;
}

function guestPlayerId(value) {
  return typeof value === 'string' && /^F\d{9}$/i.test(value) && value.toUpperCase() !== 'F000000000'
    ? value.toUpperCase() : null;
}

function normalizePlayer(side) {
  const explicit = publicPlayerId(side?.RankedinId);
  const guestId = guestPlayerId(side?.RankedinId);
  const profileUrl = typeof side?.PlayerUrl === 'string' ? side.PlayerUrl : '';
  const route = profileUrl.match(/^(?:https:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?player\/([RF]\d{9})(?=[/?#]|$)/i);
  const linked = publicPlayerId(route?.[1]);
  const conflict = Boolean(explicit && linked && explicit !== linked);
  const linkedGuest = guestPlayerId(route?.[1]);
  const confirmedGuest = guestId && (!route || linkedGuest === guestId) ? guestId : null;
  return { id: conflict ? null : explicit ?? linked, conflict, guestId, confirmedGuest, registeredAliasConflict: Boolean(explicit && linkedGuest) };
}

const hiddenRosterRecord = row => row?.IsPublished === false || row?.IsVisible === false || row?.IsHidden === true
  || row?.IsPrivate === true || row?.HasAccepted === false;

function normalizedRosterRow(source, providerId, classId) {
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    verifyScope(source, providerId, classId);
  }
  const team = source?.Participant ?? source;
  if (!team || typeof team !== 'object' || Array.isArray(team)) {
    return { providerEntryId: null, playerA: null, playerB: null, issue: 'invalid_row' };
  }
  verifyScope(team, providerId, classId);
  const providerEntryId = exactId(team.TournamentPlayerId) ?? exactId(team.EventParticipantId) ?? exactId(team.TeamId);
  const namedSlots = Object.hasOwn(team, 'FirstPlayer') || Object.hasOwn(team, 'SecondPlayer');
  const sides = namedSlots ? [team.FirstPlayer, team.SecondPlayer] : team.Players;
  if (!Array.isArray(sides) || sides.length > 2
      || sides.some(side => side != null && (typeof side !== 'object' || Array.isArray(side)))) {
    return { providerEntryId, playerA: null, playerB: null, issue: 'invalid_row' };
  }
  const first = normalizePlayer(sides[0]);
  const second = normalizePlayer(sides[1]);
  const internalIds = [exactId(sides[0]?.Id), exactId(sides[1]?.Id)];
  const withdrawn = team.HasCancelation === true || team.HasCancellation === true || Boolean(team.Cancelation ?? team.Cancellation);
  let issue = null;
  if (withdrawn) issue = 'withdrawn';
  else if (first.conflict || second.conflict) issue = 'conflicting_player_link';
  else if (!providerEntryId) issue = 'missing_entry_id';
  else if (!first.id || !second.id) issue = 'missing_player';
  else if (sides.some(side => side?.HasAccepted === false)) issue = 'unconfirmed_player';
  const identityEligible = Boolean(exactId(team.TournamentPlayerId) || exactId(team.EventParticipantId))
    && ![source, team, ...sides].some(hiddenRosterRecord);
  const guestIds = [first.guestId, second.guestId];
  const exactPairShape = sides.length === 2
    && !first.registeredAliasConflict && !second.registeredAliasConflict && !(namedSlots && Object.hasOwn(team, 'Players'));
  const acceptedPair = exactPairShape && sides.every(side => side?.HasAccepted === true);
  const acceptedGuests = acceptedPair ? [first.confirmedGuest, second.confirmedGuest] : [];
  return { providerEntryId, playerA: first.id, playerB: second.id, issue, internalIds, identityEligible, exactPairShape, guestIds, acceptedGuests };
}

function optionalRosterCount(payload) {
  const raw = rosterCountKeys.filter(key => Object.hasOwn(payload, key)).map(key => payload[key]);
  const counts = raw.map(value => typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value) ? Number(value) : value);
  return counts.length && counts.every(value => Number.isSafeInteger(value) && value >= 0 && value === counts[0]) ? counts[0] : null;
}

function flagDuplicates(rows) {
  const entries = new Map();
  const members = new Map();
  for (const { providerEntryId, playerA, playerB } of rows) {
    if (providerEntryId) entries.set(providerEntryId, (entries.get(providerEntryId) ?? 0) + 1);
    for (const player of [playerA, playerB]) {
      if (player) members.set(player, (members.get(player) ?? 0) + 1);
    }
  }
  return rows.map(row => {
    let issue = row.issue;
    if (entries.get(row.providerEntryId) > 1) issue = 'duplicate_entry_id';
    else if (members.get(row.playerA) > 1 || members.get(row.playerB) > 1) issue = 'duplicate_membership';
    return { ...row, issue, matchable: issue === null };
  });
}

function rosterClassName(value) {
  const name = typeof value === 'string' && !/[\p{Cc}\p{Cf}]/u.test(value) ? value.trim().normalize('NFC') : '';
  return name && name.length <= 160 ? name : null;
}

function rosterLabel(value, classId) {
  return rosterClassName(value) ?? `Division #${classId}`;
}

function readExportMembership(value) {
  if (value == null) return null;
  if (!Array.isArray(value.classes) || !value.classes.length || value.classes.length > maxDivisions) block('export_mismatch');
  const membership = new Map();
  let playerRows = 0;
  for (const item of value.classes) {
    const name = rosterClassName(item?.name);
    if (!name || membership.has(name) || !Array.isArray(item.players) || !item.players.length) block('export_mismatch');
    playerRows += item.players.length;
    if (playerRows > 2 * maxRosterRows) block('export_mismatch');
    const players = new Set(item.players);
    if (players.size !== item.players.length || [...players].some(id => typeof id !== 'string'
      || (publicPlayerId(id) ?? guestPlayerId(id)) !== id)) block('export_mismatch');
    membership.set(name, players);
  }
  return membership;
}

function normalizedRosterDivision(roster, providerId, classId, name) {
  if (roster.AreParticipantsPublished === false || roster.IsPublished === false) incomplete();
  const feeds = ['Participants', 'Teams'].filter(key => Object.hasOwn(roster, key)).map(key => {
    const items = list(roster[key]);
    if (items.length > maxRosterRows) incomplete();
    return items.map(row => normalizedRosterRow(row, providerId, classId));
  });
  if (!feeds.length) incomplete();
  const [first, second] = feeds;
  if (first.length && second?.length) {
    const signatures = rows => rows.map(row => JSON.stringify([
      row.providerEntryId, [row.playerA, row.playerB].sort(), row.issue,
    ])).sort();
    if ([...first, ...second].some(row => row.providerEntryId === null)
        || JSON.stringify(signatures(first)) !== JSON.stringify(signatures(second))) incomplete();
  }
  const rows = flagDuplicates(first.length ? first : second ?? first);
  const reportedRows = optionalRosterCount(roster);
  const countAgrees = rosterCountKeys.every(key => !Object.hasOwn(roster, key)) || reportedRows === rows.length;
  const classAcceptsIdentities = !hiddenRosterRecord(roster)
    && roster.HasNotConfirmedParticipants === false && roster.HasInvalidLicenseParticipants === false
    && !(first.length && second?.length);
  const pagingClear = ['HasMore', 'hasMore', 'HasNextPage', 'hasNextPage', 'IsTruncated', 'isTruncated', 'IsPartial', 'isPartial']
    .every(key => !Object.hasOwn(roster, key) || roster[key] === false)
    && ['IsComplete', 'isComplete'].every(key => !Object.hasOwn(roster, key) || roster[key] === true);
  const complete = reportedRows === rows.length && pagingClear
    && roster.HasNotConfirmedParticipants === false && roster.HasInvalidLicenseParticipants === false;
  const classAcceptsGuests = classAcceptsIdentities && pagingClear && countAgrees
    && rows.every(row => row.issue !== 'invalid_row');
  return { complete, classAcceptsIdentities, classAcceptsGuests, countAgrees, pagingClear,
    division: { providerClassId: classId, name, reportedRows, rows } };
}

async function readRosterContext(get, providerId) {
  const [{ summary, standings }, rawTabs] = await Promise.all([
    readTournamentContext(get, providerId), get('GetPlayersTabAsync', { id: providerId, language: 'en' }),
  ]);
  const divisions = rosterScope(summary, standings);
  const rosterClasses = identifiedRows(rawTabs, maxDivisions);
  sameScope(divisions, rosterClasses);
  for (const [classId, division] of divisions) {
    verifyScope(division, providerId, classId);
    verifyScope(rosterClasses.get(classId), providerId, classId);
  }
  return { divisions, rosterClasses, people: reportedPeople(summary) };
}

function identityCounts(rows, key) {
  const counts = new Map();
  for (const row of rows) {
    for (const id of row[key] ?? []) {
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

function unresolvedDivisionSlots({ classAcceptsIdentities, division }) {
  if (!classAcceptsIdentities) return [];
  const internals = identityCounts(division.rows, 'internalIds');
  const selected = [];
  for (const row of division.rows) {
    if (row.issue !== 'missing_player' || !row.identityEligible || Boolean(row.playerA) === Boolean(row.playerB)
        || !row.internalIds.every(id => id && internals.get(id) === 1)) continue;
    const missingSide = row.playerA ? 'playerB' : 'playerA';
    const [knownInternalId, missingInternalId] = row.playerA ? row.internalIds : [...row.internalIds].reverse();
    const slot = { classId: division.providerClassId, entryId: row.providerEntryId,
      knownProviderId: row.playerA || row.playerB, missingInternalId };
    selected.push({ slot, row, knownInternalId, missingSide });
  }
  return selected;
}

function guestDivisionSlots(snapshot) {
  if (!snapshot.classAcceptsGuests) return [];
  const guests = identityCounts(snapshot.division.rows, 'guestIds');
  return unresolvedDivisionSlots(snapshot).flatMap(entry => {
    const guestId = entry.row.acceptedGuests[entry.missingSide === 'playerA' ? 0 : 1];
    return guestId && guests.get(guestId) === 1 ? [{ ...entry, guestId }] : [];
  });
}

function candidateRowsValid(response, slots) {
  return Array.isArray(response) && response.length === slots.length && response.every((row, index) => {
    const slot = slots[index];
    return row?.classId === slot.classId && row.entryId === slot.entryId && row.missingInternalId === slot.missingInternalId
      && Array.isArray(row.candidates) && row.candidates.length <= 2 && new Set(row.candidates).size === row.candidates.length
      && row.candidates.every(id => publicPlayerId(id) === id && typeof id === 'string' && id !== slot.knownProviderId);
  });
}

async function boundedIdentityLookup(lookup, slots, checkedAt, signal) {
  signal.throwIfAborted();
  let onAbort;
  try {
    const cancelled = new Promise((_, reject) => { onAbort = () => reject(signal.reason); });
    signal.addEventListener('abort', onAbort, { once: true });
    return await Promise.race([lookup(slots, checkedAt, signal), cancelled]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function verifiedProfileInternalId(profile, providerId) {
  if (profile?.IsFake !== false || publicPlayerId(profile.Header?.RankedinId) !== providerId) return null;
  const internalId = exactId(profile.Id);
  const headerId = exactId(profile.Header?.PlayerId);
  if (!internalId || internalId !== headerId || (profile.PlayerId != null && exactId(profile.PlayerId) !== internalId)) return null;
  const providerAliases = [profile.RankedinId, profile.RankedInId, profile.Header.RankedInId];
  return providerAliases.some(id => id != null && publicPlayerId(id) !== providerId) ? null : internalId;
}

function applyIdentityProofs(normalized, proofs) {
  const mentions = new Map();
  const note = (classId, id) => {
    if (!id) return;
    const key = `${classId}:${id}`;
    mentions.set(key, (mentions.get(key) ?? 0) + 1);
  };
  for (const { division } of normalized) {
    for (const row of division.rows) {
      note(division.providerClassId, row.playerA);
      note(division.providerClassId, row.playerB);
    }
  }
  for (const { slot, providerId } of proofs) note(slot.classId, providerId);

  const recovered = new Set();
  for (const { slot, row, missingSide, providerId } of proofs) {
    if (mentions.get(`${slot.classId}:${providerId}`) !== 1) continue;
    row[missingSide] = providerId;
    row.issue = null;
    row.matchable = true;
    row.identityEvidence = 'profile';
    recovered.add(providerId);
  }
  return recovered.size;
}

async function recoverRosterIdentities(normalized, checkedAt, fetcher, signal, findIdentityCandidates) {
  if (typeof findIdentityCandidates !== 'function') return 0;
  const selected = normalized.flatMap(unresolvedDivisionSlots).slice(0, maxIdentityRows);
  if (!selected.length) return 0;
  const timeout = AbortSignal.timeout(identityTimeoutMs);
  const recoverySignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const slots = selected.map(({ slot }) => slot);
    const hints = await boundedIdentityLookup(findIdentityCandidates, slots, checkedAt, recoverySignal);
    if (!candidateRowsValid(hints, slots)) return 0;

    const proofs = await withRankedinSource(fetcher, recoverySignal, async get => {
      const profiles = new Map();
      const readProfile = id => {
        if (!profiles.has(id)) {
          profiles.set(id, get('../player/playerprofileinfoasync', { rankedinId: id, language: 'en' })
            .then(profile => ({ available: true, internalId: verifiedProfileInternalId(profile, id) }))
            .catch(() => ({ available: false, internalId: null })));
        }
        return profiles.get(id);
      };
      const verified = [];
      // Each review waits for the known side, then checks candidates one at a time.
      // The batch bounds active provider fetches and reuses a profile within this review.
      for (let i = 0; i < selected.length; i += requestConcurrency) {
        const checks = await Promise.all(selected.slice(i, i + requestConcurrency).map(async (entry, index) => {
          const candidates = hints[i + index].candidates;
          if (!candidates.length) return null;
          const known = await readProfile(entry.slot.knownProviderId);
          if (known.internalId !== entry.knownInternalId) return null;
          let recovered;
          for (const id of candidates) {
            const candidate = await readProfile(id);
            if (!candidate.available) return null;
            if (candidate.internalId !== entry.slot.missingInternalId) continue;
            if (recovered) return null;
            recovered = id;
          }
          return recovered ? { ...entry, providerId: recovered } : null;
        }));
        verified.push(...checks.filter(Boolean));
      }
      return verified;
    });
    return applyIdentityProofs(normalized, proofs);
  } catch {
    return 0;
  }
}

/** Read normalized pair review evidence. A ready review can still have limited roster coverage. */
export async function readRankedinHandoverRoster(providerId, { fetcher = fetch, signal, findIdentityCandidates } = {}) {
  const unavailable = (reason, id = providerId) => ({ providerId: id, checkedAt: new Date().toISOString(),
    state: 'unavailable', reason, reportedPeople: null, knownPeople: 0, recoveredPeople: 0, coverage: 'limited', divisions: [] });
  if (typeof providerId !== 'string' || !exactId(providerId)) return unavailable('identity_unverified', null);

  try {
    const { normalized, people } = await withRankedinSource(fetcher, signal, async get => {
      const { divisions, rosterClasses, people } = await readRosterContext(get, providerId);
      const entries = [...divisions];
      const normalized = [];
      let rowCount = 0;
      for (let i = 0; i < entries.length; i += requestConcurrency) {
        const batch = await Promise.all(entries.slice(i, i + requestConcurrency).map(async ([classId, sourceClass]) => {
          const roster = await readClassRosterFeed(get, providerId, classId, sourceClass);
          const name = rosterLabel(rosterClasses.get(classId).Name ?? sourceClass.Name, classId);
          return normalizedRosterDivision(roster, providerId, classId, name);
        }));
        rowCount += batch.reduce((count, { division }) => count + division.rows.length, 0);
        if (rowCount > maxRosterRows) incomplete();
        normalized.push(...batch);
      }
      const final = await readRosterContext(get, providerId);
      sameScope(divisions, final.divisions);
      if (final.people !== people || entries.some(([id, row]) => final.divisions.get(id).ParticipantsType !== row.ParticipantsType)) incomplete();

      return { normalized, people };
    });
    const checkedAt = new Date().toISOString();
    const recoveredPeople = await recoverRosterIdentities(normalized, checkedAt, fetcher, signal, findIdentityCandidates);
    const rows = normalized.flatMap(({ division }) => division.rows);
    const knownPeople = new Set(rows.flatMap(row => [row.playerA, row.playerB]).filter(Boolean)).size;
    const coverage = knownPeople === people && normalized.every(item => item.complete && item.division.rows.every(row => row.matchable))
      ? 'verified' : 'limited';
    const divisions = normalized.map(snapshot => {
      const guests = new Set(guestDivisionSlots(snapshot).map(entry => entry.row));
      return { ...snapshot.division, rows: snapshot.division.rows.map(row => ({
        providerEntryId: row.providerEntryId, playerA: row.playerA, playerB: row.playerB, matchable: row.matchable, issue: row.issue,
        identityEvidence: row.identityEvidence ?? null, guestReviewAvailable: guests.has(row),
      })) };
    });
    return { providerId, checkedAt, state: 'ready', reason: null, reportedPeople: people, knownPeople, recoveredPeople, coverage, divisions };
  } catch (error) {
    return unavailable(error instanceof EvidenceIssue ? error.reason : 'source_unavailable');
  }
}

function verifiedGuestInternalId(profile, guestId) {
  if (profile?.IsFake !== true) return null;
  const id = exactId(profile.Id);
  if (!id) return null;
  // Guest responses use zero for the inapplicable registered-profile ID.
  const numericAliases = [profile.PlayerId, profile.Header?.PlayerId].filter(value => value != null && value !== 0 && value !== '0');
  const aliases = [profile.RankedinId, profile.RankedInId, profile.Header?.RankedinId, profile.Header?.RankedInId]
    .filter(value => value != null && value !== '');
  return aliases.length && aliases.every(value => guestPlayerId(value) === guestId) && numericAliases.every(value => exactId(value) === id)
    ? id : null;
}

async function readScopedGuest(get, providerId, classId, entryId) {
  const { divisions } = await readRosterContext(get, providerId);
  const sourceClass = divisions.get(classId);
  if (!sourceClass) return null;
  const roster = await readClassRosterFeed(get, providerId, classId, sourceClass);
  const snapshot = normalizedRosterDivision(roster, providerId, classId, '');
  return guestDivisionSlots(snapshot).find(({ slot }) => slot.entryId === entryId) ?? null;
}

function guestProofInput(providerId, { slot, knownInternalId, missingSide, guestId }) {
  return JSON.stringify(['rankedin-guest-pair-v1', providerId, slot.classId, slot.entryId, missingSide,
    slot.knownProviderId, knownInternalId, guestId, slot.missingInternalId]);
}

function readPublicProfile(get, id) {
  return get('../player/playerprofileinfoasync', { rankedinId: id, language: 'en' });
}

async function guestProfilesAgree(readProfile, { slot, guestId, knownInternalId }) {
  const [known, fake] = await Promise.all([readProfile(slot.knownProviderId), readProfile(guestId)]);
  return verifiedProfileInternalId(known, slot.knownProviderId) === knownInternalId
    && verifiedGuestInternalId(fake, guestId) === slot.missingInternalId;
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function exactPopulatedClass(roster, providerId, classId, exportedPlayers) {
  const snapshot = normalizedRosterDivision(roster, providerId, classId, '');
  if (!snapshot.classAcceptsIdentities || !snapshot.countAgrees || !snapshot.pagingClear
      || (!snapshot.complete && exportedPlayers === null)) block('external_entries');
  const guests = new Map(guestDivisionSlots(snapshot).map(entry => [entry.row, entry]));
  const sourceRows = snapshot.division.rows.map(row => {
    const guest = guests.get(row) ?? null;
    const ordinaryPair = row.matchable && !row.guestIds.some(Boolean);
    if (!row.providerEntryId || !row.identityEligible || !row.exactPairShape || !(ordinaryPair || guest)) {
      block('external_entries');
    }
    return { entryId: row.providerEntryId, players: [row.playerA, row.playerB], internalIds: row.internalIds, guest };
  });
  if (exportedPlayers !== null) {
    const livePlayers = sourceRows.flatMap(({ players, guest }) => players.map(id => id ?? guest?.guestId));
    if (livePlayers.length !== exportedPlayers.size || new Set(livePlayers).size !== exportedPlayers.size
        || livePlayers.some(id => !exportedPlayers.has(id))) block('export_mismatch');
  }
  return { classId, totalEntries: sourceRows.length, sourceRows };
}

function requireConsistentPeople(classes, totalPeople) {
  const people = new Set();
  const byProviderId = new Map();
  const byInternalId = new Map();
  for (const { sourceRows } of classes) {
    for (const { players, internalIds, guest } of sourceRows) {
      for (const [index, player] of players.entries()) {
        const id = player ?? guest?.guestId;
        if (!id) block('external_entries');
        people.add(id);
        const internalId = internalIds[index];
        if (!internalId) continue;
        const identityKey = `${id[0]}:${internalId}`;
        if (byProviderId.has(id) && byProviderId.get(id) !== internalId
            || byInternalId.has(identityKey) && byInternalId.get(identityKey) !== id) block('external_entries');
        byProviderId.set(id, internalId);
        byInternalId.set(identityKey, id);
      }
    }
  }
  if (people.size !== totalPeople) block('external_entries');
}

async function readExactPopulatedRoster(get, providerId, divisions, totalPeople, exportMembership) {
  if (exportMembership) {
    const knownNames = new Set([...divisions.values()].map(division => rosterClassName(division.Name)));
    const exportedPeople = new Set();
    for (const [name, players] of exportMembership) {
      if (!knownNames.has(name)) block('export_mismatch');
      for (const id of players) exportedPeople.add(id);
    }
    if (exportedPeople.size !== totalPeople) block('export_mismatch');
  }
  const entries = [...divisions];
  const classes = [];
  let rowCount = 0;
  for (let index = 0; index < entries.length; index += requestConcurrency) {
    const batch = await Promise.all(entries.slice(index, index + requestConcurrency).map(async ([classId, division]) => {
      const roster = await readClassRosterFeed(get, providerId, classId, division);
      const exportedPlayers = exportMembership ? exportMembership.get(rosterClassName(division.Name)) ?? new Set() : null;
      return { ...exactPopulatedClass(roster, providerId, classId, exportedPlayers), className: rosterClassName(division.Name) };
    }));
    rowCount += batch.reduce((count, item) => count + item.totalEntries, 0);
    if (rowCount > maxRosterRows) block('external_entries');
    classes.push(...batch);
  }
  requireConsistentPeople(classes, totalPeople);
  classes.sort((left, right) => left.classId.localeCompare(right.classId));
  for (const { sourceRows } of classes) sourceRows.sort((left, right) => left.entryId.localeCompare(right.entryId));
  return classes;
}

function populatedRosterFingerprint(providerId, classes, bindClassNames = false) {
  return JSON.stringify(classes.map(({ classId, className, totalEntries, sourceRows }) => [classId, bindClassNames ? className : null, totalEntries,
    sourceRows.map(({ entryId, players, internalIds, guest }) => [entryId, players, internalIds, guest ? guestProofInput(providerId, guest) : null]),
  ]));
}

async function verifyPopulatedGuests(get, providerId, classes) {
  const guests = classes.flatMap(({ sourceRows }) => sourceRows.flatMap(({ guest }) => guest ? [guest] : []));
  const ids = new Set(guests.flatMap(guest => [guest.slot.knownProviderId, guest.guestId]));
  if (ids.size > maxGuestProfiles) block('external_entries');
  const profiles = new Map();
  const readProfile = id => {
    if (!profiles.has(id)) profiles.set(id, readPublicProfile(get, id));
    return profiles.get(id);
  };
  const proofs = new Map();
  const perBatch = Math.floor(requestConcurrency / 2);
  for (let i = 0; i < guests.length; i += perBatch) {
    await Promise.all(guests.slice(i, i + perBatch).map(async guest => {
      if (!await guestProfilesAgree(readProfile, guest)) block('external_entries');
      const guestProof = await sha256Hex(guestProofInput(providerId, guest));
      const guestIdentity = await sha256Hex(JSON.stringify(['rankedin-guest-identity-v1', providerId, guest.guestId, guest.slot.missingInternalId]));
      proofs.set(guest, { guestProof, guestIdentity });
    }));
  }
  return proofs;
}

function projectPopulatedRoster(totalPeople, classes, guestProofs) {
  return { totalPeople, classes: classes.map(({ classId, totalEntries, sourceRows }) => ({ classId, totalEntries,
    entries: sourceRows.map(({ entryId, players, guest }) => {
      const proof = guest ? guestProofs.get(guest) : { guestProof: null, guestIdentity: null };
      return { entryId, players, guestProof: proof.guestProof, guestIdentity: proof.guestIdentity };
    }),
  })) };
}

function projectReceiptMembers(classes) {
  return classes.flatMap(({ classId, className, sourceRows }) => className
    ? sourceRows.filter(({ internalIds, guest }) => !guest && internalIds.every(Boolean) && internalIds[0] !== internalIds[1])
      .map(({ entryId, players, internalIds }) => ({ classId, entryId, className, players: players.map((providerPlayerId, index) =>
        ({ providerPlayerId, participantId: internalIds[index] })) }))
    : []);
}

/** Fresh public proof for one exact provider guest slot. The guest identifiers stay in the source layer. */
export async function readRankedinHandoverGuestEvidence(providerId, { classId, entryId, fetcher = fetch, signal } = {}) {
  if ([providerId, classId, entryId].some(id => typeof id !== 'string' || !exactId(id))) return null;
  try {
    return await withRankedinSource(fetcher, signal, async get => {
      const guest = await readScopedGuest(get, providerId, classId, entryId);
      if (!guest) return null;
      if (!await guestProfilesAgree(id => readPublicProfile(get, id), guest)) return null;

      const proof = guestProofInput(providerId, guest);
      const latest = await readScopedGuest(get, providerId, classId, entryId);
      if (!latest || guestProofInput(providerId, latest) !== proof) return null;
      return { providerId, classId, entryId, knownProviderId: guest.slot.knownProviderId, sourceProof: await sha256Hex(proof),
        checkedAt: new Date().toISOString() };
    });
  } catch {
    return null;
  }
}
