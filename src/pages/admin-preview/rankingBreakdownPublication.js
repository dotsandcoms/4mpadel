import Papa from 'papaparse';
import { decimalValue, isRankingEntityId, rankingPublicationLabels, verifyRankingPublicationScope } from './sapaMainPublication.js';

const columns = ['playerId', 'eventId', 'divisionId', 'points', 'position', 'counted'];
export const rankingBreakdownColumns = columns.join(',');
export const rankingBreakdownCsvLimit = 5_000_000;
const rowLimit = 25_000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const reviewKey = /^[a-f0-9]{64}$/;
const rowKey = row => `${row.playerId}:${row.eventId}:${row.divisionId}`;
const pointsValue = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isoDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const hasText = value => typeof value === 'string' && Boolean(value.trim());
const hasPublishedTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

export function readRankingBreakdownCsv(csv) {
  if (csv.length > rankingBreakdownCsvLimit) throw new Error('Choose a CSV up to 5 MB.');
  const { data, errors, meta } = Papa.parse(csv, {
    header: true, delimiter: ',', skipEmptyLines: 'greedy',
    transformHeader: value => value.trim(), transform: value => value.trim(),
  });
  if (meta.fields?.length !== columns.length || !columns.every(column => meta.fields.includes(column))) {
    throw new Error(`Use the CSV header ${rankingBreakdownColumns}.`);
  }
  if (errors.length) throw new Error(`Check the six values in result row ${(errors[0].row ?? 0) + 1}.`);
  if (!data.length) throw new Error('Add results below the CSV header.');
  if (data.length > rowLimit) throw new Error('Provide no more than 25,000 result rows.');
  const entries = new Set();
  return data.map((row, index) => {
    const { playerId, eventId, divisionId } = row;
    const label = `Result row ${index + 1}`;
    if (!isRankingEntityId(playerId) || !isRankingEntityId(eventId)) {
      throw new Error(`${label} needs the 4M player and event IDs. Keep IDs as plain text when exporting the CSV.`);
    }
    if (!uuid.test(divisionId) && divisionId !== 'team:season' && !(divisionId.startsWith('archive:') && isRankingEntityId(divisionId.slice(8)))) {
      throw new Error(`${label} needs a 4M division ID, an archived class ID such as archive:123, or team:season for a league without pools.`);
    }
    const points = Number(row.points);
    if (!/^\d+(?:\.\d+)?$/.test(row.points) || !pointsValue(points) || decimalValue(row.points) !== decimalValue(points)) {
      throw new Error(`${label} needs a non-negative points value. Use a period for decimals.`);
    }
    const position = /^1st$/i.test(row.position) ? '1' : row.position;
    if (!position || Array.from(position).length > 50 || Array.from(position).some(character => character < ' ' || character === '\x7f')) {
      throw new Error(`${label} needs an official position of up to 50 characters.`);
    }
    if (!/^(true|false)$/i.test(row.counted)) throw new Error(`${label} needs true or false under counted.`);
    const result = { playerId, eventId, divisionId, points, position, counted: row.counted.toLowerCase() === 'true' };
    const key = rowKey(result);
    if (entries.has(key)) throw new Error(`${label} repeats a result for the same player, event and division.`);
    entries.add(key);
    return result;
  });
}

const methods = {
  status: 'get_admin_native_ranking_breakdown_status',
  review: 'review_native_ranking_breakdown_update',
  publish: 'publish_native_ranking_breakdown_update',
};

function matchesEdition(data, edition) {
  return data?.version === 1 && data.category === edition.category && data.edition === edition.edition
    && data.editionRevision === edition.revision && Number.isInteger(data.revision) && data.revision > 0
    && hasText(data.reference) && Number.isInteger(data.playerCount) && data.playerCount > 0 && data.playerCount <= edition.sourceCount
    && Number.isInteger(data.rowCount) && data.rowCount >= data.playerCount && data.rowCount <= rowLimit;
}

function matchesRows(data, payload) {
  if (data.rowCount !== payload.p_rows.length || data.playerCount !== new Set(payload.p_rows.map(row => row.playerId)).size) return false;
  if (!Array.isArray(data.rows) || data.rows.length !== data.rowCount) return false;
  const pendingRows = new Map(payload.p_rows.map(row => [rowKey(row), row]));
  const totals = new Map();
  return data.rows.every(row => {
    if (!row) return false;
    const key = rowKey(row);
    const expected = pendingRows.get(key);
    if (!expected) return false;
    pendingRows.delete(key);
    if (totals.has(row.playerId) && totals.get(row.playerId) !== row.rankingPoints) return false;
    totals.set(row.playerId, row.rankingPoints);
    return expected.points === row.points && expected.position === row.position && expected.counted === row.counted
      && hasText(row.playerName) && hasText(row.eventName) && hasText(row.divisionName) && isoDay(row.eventDate)
      && pointsValue(row.rankingPoints) && (row.tier === null || hasText(row.tier))
      && ['tournament', 'team_league'].includes(row.eventType)
      && (row.source === 'native' || row.source === 'archive');
  });
}

function matchesRetainedCounts(data, edition) {
  return Number.isInteger(data.retainedPlayerCount) && data.retainedPlayerCount >= 0
    && data.playerCount + data.retainedPlayerCount <= edition.sourceCount
    && Number.isInteger(data.retainedRowCount) && data.retainedRowCount >= data.retainedPlayerCount
    && (data.retainedPlayerCount > 0 || data.retainedRowCount === 0)
    && data.rowCount + data.retainedRowCount <= rowLimit;
}

export async function requestRankingBreakdown(client, context, action, edition, payload = {}, reviewed = null) {
  await verifyRankingPublicationScope(client, context);
  if (!Object.hasOwn(rankingPublicationLabels, edition.category) || !isoDay(edition.edition) || !Number.isInteger(edition.revision) || edition.revision <= 0) {
    throw new Error('Choose a current published ranking edition.');
  }
  const args = { ...payload, p_category: edition.category, p_edition_revision: edition.revision };
  const request = client.rpc(methods[action], args);
  const { data, error } = await (typeof request.abortSignal === 'function' ? request.abortSignal(context.signal) : request);
  const active = await client.auth.getUser();
  if (!context.isCurrent()) throw new Error('The workspace changed. Reopen Ranking editions.');
  if (active.error || active.data?.user?.id !== context.userId) throw new Error('Your signed-in account changed. Reopen Ranking editions.');
  if (error?.code === '42883' || error?.code === 'PGRST202') {
    throw Object.assign(new Error('Ranking breakdown publication is unavailable on this connection.'), { code: 'unsupported' });
  }
  if (error) throw error;
  if (action === 'status' && data === null) return data;
  if (matchesEdition(data, edition)) {
    if (action === 'status' && hasPublishedTime(data.publishedAt)) return data;
    if (action === 'review' && data.reference === payload.p_reference && typeof data.reviewKey === 'string'
        && reviewKey.test(data.reviewKey) && matchesRows(data, payload) && matchesRetainedCounts(data, edition)) return data;
    if (action === 'publish' && data.reference === reviewed?.reference && data.revision === reviewed.revision
        && data.rowCount === reviewed.rowCount + reviewed.retainedRowCount
        && data.playerCount === reviewed.playerCount + reviewed.retainedPlayerCount && hasPublishedTime(data.publishedAt)) return data;
  }
  throw new Error('Could not verify the ranking breakdown returned by 4M.');
}
