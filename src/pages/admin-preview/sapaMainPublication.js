import Papa from 'papaparse';
import { NATIVE_CIRCUIT_RANKINGS } from '../../../mobile/src/lib/sapa-main-ranking-edition.ts';
import { verifyEntityAccess } from './organisationFederationData.js';

const sapaMainCategories = [['men', 'Men'], ['women', 'Women']];
const circuitCategories = Object.entries(NATIVE_CIRCUIT_RANKINGS);
const circuitCategoryIds = circuitCategories.map(([category]) => category);
export const rankingPublicationGroups = [
  { label: 'SAPA Main', categories: sapaMainCategories },
  ...['Broll Pro Tour', 'SA Grand Tour'].map(organisation => ({
    label: organisation,
    categories: circuitCategories.filter(([, item]) => item.organisation === organisation)
      .map(([category, item]) => [category, item.label]),
  })),
];
export const rankingPublicationLabels = Object.fromEntries(rankingPublicationGroups.flatMap(group =>
  group.categories.map(([category, label]) => [category, `${group.label} · ${label}`])));
export const standingsCsvLimit = 1_000_000;

const standingsColumns = ['playerId', 'rank', 'points'];
const playerIdPattern = /^[1-9]\d{0,18}$/;
const maxPlayerId = '9223372036854775807';
const issueUnavailable = new Set(['42883', 'PGRST202']);

export function decimalValue(value) {
  const [mantissa, exponent = 0] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const raw = (whole + fraction).replace(/^0+/, '');
  if (!raw) return '0';
  const digits = raw.replace(/0+$/, '');
  return digits + 'e' + (Number(exponent) - fraction.length + raw.length - digits.length);
}

export function isRankingEntityId(value) {
  return typeof value === 'string' && playerIdPattern.test(value) && (value.length < maxPlayerId.length || value <= maxPlayerId);
}

export function readStandingsCsv(text) {
  if (text.length > standingsCsvLimit) throw new Error('Choose a CSV up to 1 MB.');
  const { data, errors, meta } = Papa.parse(text, {
    header: true, delimiter: ',', skipEmptyLines: 'greedy',
    transformHeader: value => value.trim(), transform: value => value.trim(),
  });
  if (meta.fields?.length !== standingsColumns.length || !standingsColumns.every(column => meta.fields.includes(column))) {
    throw new Error('Use the CSV header playerId,rank,points.');
  }
  if (errors.length) throw new Error('Check that each CSV row has one player ID, rank and points value.');
  if (!data.length) throw new Error('Add the approved standings below the CSV header.');
  if (data.length > 10_000) throw new Error('Provide no more than 10,000 ranking rows.');

  const players = new Set();
  let previousRank = 1;
  return data.map((row, index) => {
    const { playerId } = row;
    const rank = Number(row.rank);
    const points = Number(row.points);
    const label = `Standings row ${index + 1}`;
    if (!isRankingEntityId(playerId)) {
      throw new Error(`${label} needs a valid 4M player ID. Keep IDs as plain text when exporting the CSV.`);
    }
    if (players.has(playerId)) throw new Error(`${label} repeats a 4M player ID.`);
    if (!/^\d+$/.test(row.rank) || rank > 2_147_483_647 || rank < previousRank || !index && rank !== 1) {
      throw new Error(`${label} needs a rank in ascending order, starting at 1.`);
    }
    if (!/^\d+(?:\.\d+)?$/.test(row.points) || !Number.isFinite(points)) {
      throw new Error(`${label} needs a non-negative points value. Use a period for decimals.`);
    }
    if (decimalValue(row.points) !== decimalValue(points)) throw new Error(`${label} has more precision than the points field supports.`);
    previousRank = rank;
    players.add(playerId);
    return { playerId, rank, points };
  });
}

function isReceipt(data, category) {
  return data?.category === category && /^\d{4}-\d{2}-\d{2}$/.test(data.edition) && Number.isFinite(Date.parse(data.edition))
    && typeof data.reference === 'string'
    && Number.isInteger(data.sourceCount) && data.sourceCount > 0 && Number.isInteger(data.revision);
}

const matchesEdition = (data, payload) => isReceipt(data, payload.p_category) && data.edition === payload.p_edition
  && data.reference === payload.p_reference && data.sourceCount === payload.p_rows.length;
const isPublishedReceipt = (data, category) => isReceipt(data, category) && typeof data.publishedAt === 'string';

function readPublicationStatus(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const configuredCircuits = circuitCategoryIds.filter(category => Object.hasOwn(data, category));
  // Earlier deployments expose only the two SAPA Main categories. Treat the new contract as a unit.
  if (configuredCircuits.length && configuredCircuits.length !== circuitCategoryIds.length) return null;
  const categories = [...sapaMainCategories.map(([category]) => category), ...configuredCircuits];
  if (!categories.every(category => data[category] === null || isPublishedReceipt(data[category], category))) return null;
  return Object.fromEntries(categories.map(category => [category, data[category]]));
}

export async function verifyRankingPublicationScope(client, context) {
  if (context.scopeId !== 'all') throw new Error('Switch to All 4M Padel to manage ranking editions.');
  const access = await verifyEntityAccess(client, 'federations', context);
  if (!access.superAdmin || !context.isCurrent()) throw new Error('Current platform super-admin access is required.');
}

export async function requestSapaMainPublication(client, context, action, payload) {
  await verifyRankingPublicationScope(client, context);
  if (action !== 'status' && !Object.hasOwn(rankingPublicationLabels, payload?.p_category)) {
    throw new Error('Choose a supported ranking category.');
  }
  const method = {
    status: 'get_admin_native_sapa_main_status',
    review: 'review_native_sapa_main_ranking_edition',
    publish: 'publish_native_sapa_main_ranking_edition',
  }[action];
  const request = client.rpc(method, payload);
  const { data, error } = await (typeof request.abortSignal === 'function' ? request.abortSignal(context.signal) : request);
  if (!context.isCurrent()) throw new Error('The workspace changed. Open Ranking editions again.');
  if (error) {
    if (issueUnavailable.has(error.code)) throw new Error('Ranking publication is unavailable on this connection.');
    throw error;
  }
  if (action === 'status') {
    const editions = readPublicationStatus(data);
    if (editions) return editions;
  }
  if (action === 'publish' && matchesEdition(data, payload) && typeof data.publishedAt === 'string') return data;
  if (action === 'review' && matchesEdition(data, payload) && typeof data.reviewKey === 'string' && data.reviewKey
    && Array.isArray(data.rows) && data.rows.length === payload.p_rows.length) {
    const submitted = new Map(payload.p_rows.map(row => [row.playerId, row]));
    if (data.rows.every(row => {
      const expected = submitted.get(row?.playerId);
      if (!expected) return false;
      submitted.delete(row.playerId);
      return expected.rank === row.rank && expected.points === row.points && typeof row.name === 'string';
    })) return data;
  }
  throw new Error('Could not verify the ranking edition returned by 4M.');
}
