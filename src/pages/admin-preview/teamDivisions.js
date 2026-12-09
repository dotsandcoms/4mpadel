import { seedTeams } from '../../utils/teamSeeding.js';
import { resolveRegistrationDivision } from '../../utils/registrationDivision.js';
import { divisionRankingSource, resolvePlayerRanking } from '../../utils/playerRankingSelection.js';
import { matchingPublishedSeed, parsePublishedSeedEdition } from './competition/sapa-main-draw-seeds.ts';
import { nativeSapaSeedCategory } from './competition/sapa-main-ranking-edition.ts';
import { verifyEventOperationAccess } from './eventOperationAccess.js';
import { readAll } from './playersData.js';

const publishedStatuses = ['published', 'in_progress', 'completed'];
const noPublishedSeeds = new Map();
const normalizeEmail = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const editionDate = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'UTC' });

export function nativeTeamSeedDivisions(eventId, divisions, draws) {
  const groups = new Map();
  const mainDraws = draws.filter(draw => draw.draw_kind === 'main' && draw.status !== 'archived'
    && String(draw.event_id) === String(eventId));
  for (const division of divisions) {
    if (division.id == null || (division.event_id != null && String(division.event_id) !== String(eventId))) continue;
    const divisionId = String(division.id);
    const current = mainDraws.filter(draw => String(draw.division_id) === divisionId);
    const configured = nativeSapaSeedCategory(division.seeding_ranking_source);
    if (!configured && !current.some(draw => draw.native_seed_edition != null)) continue;
    const [draw] = current;
    const edition = parsePublishedSeedEdition(draw?.native_seed_edition);
    const published = Boolean(draw && current.length === 1 && publishedStatuses.includes(draw.status)
      && division.is_active !== false && !division.cancelled_at);
    groups.set(divisionId, published && edition && draw.id && (!configured || edition.category === configured)
      ? { drawId: String(draw.id), edition }
      : { drawId: null, status: published ? 'unavailable' : 'unpublished' });
  }
  return groups;
}

function sameEdition(left, right) {
  return left?.category === right.category && left?.edition === right.edition && left?.editionRevision === right.editionRevision;
}

export async function readNativeTeamSeeds({ client, eventId, scopeId, userId, targets, signal }) {
  const byDraw = new Map([...targets].filter(([, target]) => target.drawId).map(([divisionId, target]) => [target.drawId, { divisionId, ...target }]));
  const receipts = new Map();
  if (!byDraw.size) return receipts;
  await verifyEventOperationAccess({ client, eventId, expectedUserId: userId, scopeId, signal });
  const rows = await readAll(() => client.from('draw_entries')
    .select('id, draw_id, source_registration_id, player_one_name, player_two_name, seed_number, seeding_value, registration_email:snapshot->>registration_email, partner_email:snapshot->>partner_email, draws!inner(event_id, division_id, draw_kind, status, native_seed_edition:scoring_rules->native_seed_edition)')
    .in('draw_id', [...byDraw.keys()]).eq('draws.event_id', eventId).eq('draws.draw_kind', 'main').in('draws.status', publishedStatuses).order('id'), signal);
  for (const row of rows) {
    const draw = row.draws;
    const target = byDraw.get(String(row.draw_id));
    if (!target || String(draw?.event_id) !== String(eventId) || String(draw?.division_id) !== target.divisionId
      || draw?.draw_kind !== 'main' || !publishedStatuses.includes(draw?.status)
      || !sameEdition(parsePublishedSeedEdition(draw.native_seed_edition), target.edition)) continue;
    if (!receipts.has(target.divisionId)) receipts.set(target.divisionId, { edition: target.edition, teams: [] });
    const emails = [row.registration_email, row.partner_email].map(normalizeEmail).sort();
    const players = [row.player_one_name, row.player_two_name];
    if (!row.source_registration_id || !emails.every(Boolean) || emails[0] === emails[1]
      || !players.every(name => typeof name === 'string' && name.trim())) continue;
    const seed = Number(row.seed_number);
    const points = row.seeding_value == null ? null : Number(row.seeding_value);
    receipts.get(target.divisionId).teams.push({ registrationId: String(row.source_registration_id), players, emails,
      seed: Number.isSafeInteger(seed) && seed > 0 ? seed : null,
      totalPoints: points != null && Number.isFinite(points) && points >= 0 ? points : null });
  }
  return receipts;
}

export function nativeTeamSeeding(team, division, targets = noPublishedSeeds, seedData) {
  const id = String(division?.id ?? '');
  const target = targets.get(id) ?? (nativeSapaSeedCategory(division?.seeding_ranking_source) ? { status: 'unpublished' } : null);
  if (!target) return null;
  const saved = seedData?.receipts?.get(id);
  const [lead, partner] = team || [];
  const names = [lead?.full_name, partner ? partner.full_name : lead?.partner_name];
  const emails = [lead?.email, partner ? partner.email : lead?.partner_email].map(normalizeEmail).sort();
  const sameEmails = addresses => addresses.every((address, index) => address && address === emails[index]);
  const match = saved && names.every(name => typeof name === 'string' && name.trim())
    ? matchingPublishedSeed(saved.teams, team.map(player => String(player.id)), names) : null;
  const registration = match && team.find(player => String(player.id) === match.registrationId);
  const sourceEmails = [registration?.email, registration?.partner_email].map(normalizeEmail).sort();
  const exact = match && sameEmails(match.emails) && sameEmails(sourceEmails) && match.totalPoints != null ? match : null;
  return { seed: exact?.seed ?? null, totalPoints: exact?.totalPoints ?? null, edition: saved?.edition ?? target.edition ?? null,
    status: saved ? 'published' : target.status || (seedData ? 'unavailable' : 'loading') };
}

export function nativeTeamSeedSummary(seeding) {
  if (seeding.status === 'unpublished') return '4M seeds awaiting publication';
  if (seeding.status === 'loading') return 'Loading published 4M seeds…';
  if (seeding.status === 'unavailable') return 'Published 4M seeds unavailable';
  const { category, edition } = seeding.edition;
  return `4M SAPA Main · ${category === 'men' ? 'Men' : 'Women'} · ${editionDate.format(new Date(edition))}`;
}

export function registrationRanking(registration, divisions) {
  const division = resolveRegistrationDivision(registration, divisions);
  return resolvePlayerRanking(registration?._player || registration, divisionRankingSource(division));
}

export function currentDivisionLabel(registration, divisions, fallback = row => row?.division || '') {
  return resolveRegistrationDivision(registration, divisions)?.name || fallback(registration);
}

export function groupTeamDivisions(teams, divisions, getDivision, visibleIds, selectedDivision = 'All divisions', hideEmpty = false,
  nativeTargets = noPublishedSeeds, seedData) {
  const groups = new Map(divisions.map(division => {
    const name = division.name || division.division_name || 'Unnamed division';
    const key = division.id != null ? `id:${division.id}` : `name:${name}`;
    return [key, { key, name, division, teams: [] }];
  }));
  teams.forEach(players => {
    const name = currentDivisionLabel(players[0], divisions, getDivision);
    const division = resolveRegistrationDivision(players[0], divisions);
    const key = division?.id != null ? `id:${division.id}` : `name:${name}`;
    if (!groups.has(key)) groups.set(key, { key, name, division: division || {}, teams: [] });
    groups.get(key).teams.push({ players });
  });
  return [...groups.values()].map(group => {
    const rankingSource = divisionRankingSource(group.division);
    const nativeSeeding = nativeTeamSeeding(null, group.division, nativeTargets, seedData);
    const seeded = nativeSeeding
      ? group.teams.map(team => ({ ...team, ...nativeTeamSeeding(team.players, group.division, nativeTargets, seedData) }))
        .sort((a, b) => Number(a.seed == null) - Number(b.seed == null) || (a.seed ?? 0) - (b.seed ?? 0))
      : seedTeams(group.teams.map(team => ({ ...team, rankingSource,
        playerPoints: team.players.map(player => registrationRanking(player, divisions).points),
      })), player => registrationRanking(player, divisions).points);
    return { ...group, total: group.teams.length, rankingSource, nativeSeeding,
      teams: seeded.filter(team => team.players.some(player => visibleIds.has(String(player.id)))) };
  }).filter(group => (selectedDivision === 'All divisions' || group.name === selectedDivision)
    && (!hideEmpty || group.teams.length > 0));
}
