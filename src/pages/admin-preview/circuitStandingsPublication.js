import { NATIVE_CIRCUIT_RANKINGS } from './competition/sapa-main-ranking-edition.ts';
import { isEditionDay } from './nativeAwardsEdition.js';
import { decimalValue, isRankingEntityId, verifyRankingPublicationScope } from './sapaMainPublication.js';

export const circuitFileLimit = 1_000_000;
const editionFields = ['category', 'edition', 'sourceReference', 'sourceCount', 'rows'];
const rowFields = ['playerId', 'rank', 'points'];
const exactFields = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));

export function readCircuitStandingsFile(text) {
  let edition;
  try {
    edition = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('Choose a valid JSON file.');
  }
  if (!exactFields(edition, editionFields)) throw new Error('Include the category, edition, source reference, player count and rows.');
  if (typeof edition.category !== 'string' || !Object.hasOwn(NATIVE_CIRCUIT_RANKINGS, edition.category)) {
    throw new Error('Use one of the listed Broll Pro Tour or SA Grand Tour category codes.');
  }
  if (!isEditionDay(edition.edition)) throw new Error('Enter a valid edition date in YYYY-MM-DD format.');
  const sourceReference = typeof edition.sourceReference === 'string' ? edition.sourceReference.trim() : '';
  if (!sourceReference || [...sourceReference].length > 200 || /[\u0000-\u001f\u007f]/u.test(sourceReference)) {
    throw new Error('Use an official source reference of up to 200 characters.');
  }
  if (!Array.isArray(edition.rows) || !Number.isInteger(edition.sourceCount)
    || edition.sourceCount < 1 || edition.sourceCount > 10_000 || edition.sourceCount !== edition.rows.length) {
    throw new Error('The official player count must match the complete file of 1 to 10,000 rows.');
  }

  const seen = new Set();
  let previousRank = 1;
  const rows = edition.rows.map((row, index) => {
    const label = 'Row ' + (index + 1);
    if (!exactFields(row, rowFields) || !isRankingEntityId(row.playerId)) {
      throw new Error(label + ' needs a 4M player ID in quotes, a rank and points.');
    }
    if (seen.has(row.playerId)) throw new Error(label + ' repeats a 4M player ID.');
    if (!Number.isInteger(row.rank) || row.rank < previousRank || row.rank > 2_147_483_647 || (index === 0 && row.rank !== 1)) {
      throw new Error(label + ' needs a rank in ascending order, starting at 1.');
    }
    const points = Number(row.points);
    if (typeof row.points !== 'string' || !/^\d+(?:\.\d+)?$/.test(row.points) || !Number.isFinite(points)
      || decimalValue(row.points) !== decimalValue(points)) {
      throw new Error(label + ' needs non-negative points in quotes, for example "120.5".');
    }
    previousRank = row.rank;
    seen.add(row.playerId);
    return { playerId:row.playerId, rank:row.rank, points };
  });
  return { p_category:edition.category, p_edition:edition.edition, p_source_reference:sourceReference,
    p_source_count:edition.sourceCount, p_rows:rows };
}

const matchesEdition = (data, payload) => data?.category === payload.p_category
  && data.edition === payload.p_edition && data.sourceCount === payload.p_source_count;
const reviewKeyPattern = /^[a-f0-9]{64}$/;
const validReview = (data, payload) => matchesEdition(data, payload) && data.reference === payload.p_source_reference
  && Number.isSafeInteger(data.previousRevision) && data.previousRevision >= 0 && reviewKeyPattern.test(data.reviewKey)
  && Array.isArray(data.rows) && data.rows.length === payload.p_rows.length && data.rows.every((row, index) => {
    const expected = payload.p_rows[index];
    return row?.playerId === expected.playerId && row.rank === expected.rank && row.points === expected.points
      && typeof row.name === 'string' && row.name.trim().length > 0
      && (row.change === null || Number.isInteger(row.change));
  });

export async function requestCircuitStandings(client, context, payload, reviewed = null) {
  if (reviewed && !validReview(reviewed, payload)) throw new Error('Review the exact edition again before publishing.');
  await verifyRankingPublicationScope(client, context);
  const request = reviewed
    ? client.rpc('publish_native_circuit_ranking_edition', { ...payload, p_confirmed:true, p_review_key:reviewed.reviewKey })
    : client.rpc('review_native_circuit_ranking_edition', payload);
  const { data, error } = await (typeof request.abortSignal === 'function' ? request.abortSignal(context.signal) : request);
  if (!context.isCurrent()) throw new Error('Reopen Circuit standings to continue.');
  const active = await client.auth.getUser();
  if (!context.isCurrent() || active.error || active.data?.user?.id !== context.userId) {
    throw new Error('Your signed-in account changed. Reopen Ranking editions.');
  }
  if (['42883', 'PGRST202'].includes(error?.code)) {
    throw new Error('Circuit standings publication is unavailable on this connection.');
  }
  if (error) throw error;
  if (!reviewed && validReview(data, payload)) return data;
  if (reviewed && matchesEdition(data, payload) && data.revision === reviewed.previousRevision + 1
    && typeof data.publishedAt === 'string' && Number.isFinite(Date.parse(data.publishedAt))) return data;
  throw new Error(reviewed ? '4M could not verify the publication receipt. Confirm and retry this edition.'
    : '4M returned standings that differ from the uploaded file. Review again.');
}
