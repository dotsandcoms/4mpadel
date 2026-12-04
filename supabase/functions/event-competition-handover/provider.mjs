const api = 'https://api.rankedin.com/v1/tournament/';
const maxBytes = 512 * 1024;
const maxDivisions = 24;
const maxResultFeeds = 24;
const requestConcurrency = 4;
const checkTimeoutMs = 16_000;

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

async function readMetadata(get, providerId) {
  const [info, standings] = await Promise.all([
    get('GetInfoAsync', { id: providerId, language: 'en' }),
    get('GetStandingsAsync', { id: providerId }),
  ]);
  const summary = record(info?.TournamentSidebarModel);
  if (exactId(summary.TournamentId) !== providerId || exactId(standings?.TournamentId) !== providerId) {
    throw new EvidenceIssue('identity_unverified');
  }
  if (flag(standings.IsFinished)) block('results_exist');
  if (flag(standings.IsActive)) block('source_started');
  const start = sourceDate(summary.StartDate);
  if (start <= Date.now()) block('source_started');
  const people = summary.TotalUniquePersonsInTournament;
  if (!Number.isSafeInteger(people) || people < 0) incomplete();
  if (people > 0) block('external_entries');
  const classes = identifiedRows(summary.Classes, maxDivisions);
  const divisions = identifiedRows(standings.Classes, maxDivisions);
  sameScope(classes, divisions);
  if (!divisions.size || [...divisions.values()].some(row => !Number.isInteger(row.ParticipantsType))) incomplete();
  const rankings = identifiedRows(standings.Rankings, maxResultFeeds);
  sameScope(rankings, identifiedRows(summary.Rankings, maxResultFeeds));
  if (divisions.size * Math.max(1, rankings.size) > maxResultFeeds) incomplete();
  return { divisions, rankings, start };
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

async function readClassRoster(get, providerId, classId, division) {
  const roster = record(await get('GetPlayersForClassAsync', {
    tournamentId: providerId, tournamentClassId: classId, language: 'en',
  }));
  verifyScope(roster, providerId, classId);
  if (roster.ParticipantType !== division.ParticipantsType) incomplete();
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

/** Confirm public evidence for an exact tournament, with the provider read again at handover. */
export async function readRankedinHandoverEvidence(providerId, { fetcher = fetch, signal } = {}) {
  const receipt = (state, reason, id = providerId) => ({ state, reason, providerId: id, checkedAt: new Date().toISOString() });
  if (typeof providerId !== 'string' || !exactId(providerId)) return receipt('unavailable', 'identity_unverified', null);

  const controller = new AbortController();
  const deadline = AbortSignal.timeout(checkTimeoutMs);
  const requestSignal = AbortSignal.any(signal ? [deadline, controller.signal, signal] : [deadline, controller.signal]);
  const get = (route, parameters) => readJson(fetcher, route, parameters, requestSignal);
  try {
    const { divisions, rankings, start } = await readMetadata(get, providerId);
    await readPublicationState(get, providerId, divisions);
    const rosterClasses = identifiedRows(await get('GetPlayersTabAsync', { id: providerId, language: 'en' }), maxDivisions);
    sameScope(divisions, rosterClasses);
    const rankingIds = rankings.size ? [...rankings.keys()] : ['0'];
    const checks = [];
    for (const [classId, division] of divisions) {
      checks.push(() => readClassRoster(get, providerId, classId, division));
      for (const rankingId of rankingIds) checks.push(() => readClassResults(get, providerId, classId, rankingId));
    }
    for (let i = 0; i < checks.length; i += requestConcurrency) {
      await Promise.all(checks.slice(i, i + requestConcurrency).map(check => check()));
    }
    const final = await readMetadata(get, providerId);
    sameScope(divisions, final.divisions);
    sameScope(rankings, final.rankings);
    if (final.start !== start || [...divisions].some(([id, row]) => final.divisions.get(id).ParticipantsType !== row.ParticipantsType)) {
      incomplete();
    }
    await readPublicationState(get, providerId, divisions);
    requestSignal.throwIfAborted();
    return receipt('clear', null);
  } catch (error) {
    return error instanceof EvidenceIssue ? receipt(error.state, error.reason) : receipt('unavailable', 'source_unavailable');
  } finally {
    controller.abort();
  }
}
