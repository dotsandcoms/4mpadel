import { verifyEntityAccess } from './organisationFederationData.js';

export const organisationActivityPageSize = 25;
const categories = {
  organisation: ['organisation', 'organization'],
  member: ['member'],
  event: ['event', 'division'],
};
const summaryFields = 'id,actor_email,action,entity_type,entity_id,created_at,details->>event_name,details->>name,details->>division_name';

async function requireAuditAccess(client, context) {
  context.signal?.throwIfAborted();
  if (context.scopeId !== 'all') throw new Error('Organisation activity requires current platform super-admin access.');
  const access = await verifyEntityAccess(client, 'organisations', context);
  if (!access.superAdmin) throw new Error('Organisation activity requires current platform super-admin access.');
}

async function readActivity(read, signal) {
  let result = await read('organisation_id');
  // The original July migration used US spelling.
  if (result.error?.code === '42703' && /\borg_audit_log\.organisation_id\b/.test(result.error.message)) {
    signal?.throwIfAborted();
    result = await read('organization_id');
  }
  return result;
}

// Only project reviewable event fields. The full audit payload can include payment
// details and internal controls that don't belong in a sanction review.
const historyFields = [
  'event_name', 'sapa_status', 'organiser_name', 'start_date', 'end_date', 'start_time', 'end_time',
  'venue', 'venues', 'address', 'city', 'entry_fee', 'default_match_format', 'points', 'license_required_default',
  'sanctioning_details', 'registration_opens_at', 'registration_closes_at', 'max_teams_capacity',
];
const historyProjection = status => [
  'created_at', 'action', `initial:details->after->>${status}`,
  `status:details->changes->${status}`,
  ...historyFields.map(field => `${field}:details->changes->${field}`),
].join(',');

export async function loadSanctionHistory(client, context, access, eventId, organisationId, decisionField = 'federation_sanction_status') {
  // Reuse the live grant from the scoped event read, then verify it again before display.
  if (!access.superAdmin || context.scopeId !== 'all' || !organisationId) return null;
  const { data, error } = await readActivity(column => {
    const query = client.from('org_audit_log').select(historyProjection(decisionField))
      .eq('entity_type', 'event').eq('entity_id', eventId).eq(column, organisationId)
      .in('action', ['event.created', 'event.updated'])
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(20);
    return context.signal ? query.abortSignal(context.signal) : query;
  }, context.signal);
  await requireAuditAccess(client, context);
  if (error) return { unavailable: true };

  // Work backwards only as far as the current request. Older events may have
  // no recorded submission, so don't infer a submission time from an edit.
  const edits = [];
  for (const row of data || []) {
    if (row.status && row.status.to !== 'pending') break;
    const fields = Object.fromEntries(historyFields.filter(key =>
      row[key] && Object.hasOwn(row[key], 'from') && Object.hasOwn(row[key], 'to')
    ).map(key => [key, row[key]]));
    if (Object.keys(fields).length) edits.push({ at: row.created_at, fields });
    if (row.status?.to === 'pending' || row.initial === 'pending') {
      return { edits, submittedAt: row.created_at, resubmitted: row.status?.from === 'rejected' };
    }
    if (row.action === 'event.created') break;
  }
  return { edits };
}

export async function loadOrganisationActivity(client, context, category, page, sort) {
  if ((category && !Object.hasOwn(categories, category)) || !Number.isSafeInteger(page) || page < 1) {
    throw new Error('Choose a valid organisation activity filter and page.');
  }
  await requireAuditAccess(client, context);
  const start = (page - 1) * organisationActivityPageSize;
  const readPage = column => {
    const organisationColumn = column === 'organisation_id' ? column : 'organisation_id:organization_id';
    let query = client.from('org_audit_log').select(`${summaryFields},${organisationColumn}`);
    if (category) query = query.in('entity_type', categories[category]);
    const field = ['action', 'actor_email', 'created_at'].includes(sort?.field) ? sort.field : 'created_at';
    query = query.order(field, { ascending: sort?.ascending === true, nullsFirst: false }).order('id', { ascending: false })
      .range(start, start + organisationActivityPageSize);
    return context.signal ? query.abortSignal(context.signal) : query;
  };
  const { data, error } = await readActivity(readPage, context.signal);
  if (error) throw error;
  await requireAuditAccess(client, context);
  const rows = data || [];
  return { rows: rows.slice(0, organisationActivityPageSize), hasMore: rows.length > organisationActivityPageSize };
}

export async function loadOrganisationActivityDetails(client, context, id) {
  if (!id) throw new Error('Choose an organisation activity record.');
  await requireAuditAccess(client, context);
  let query = client.from('org_audit_log').select('id,details').eq('id', id);
  if (context.signal) query = query.abortSignal(context.signal);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  await requireAuditAccess(client, context);
  if (data?.id !== id) throw new Error('That organisation activity record could not be loaded.');
  return data.details;
}
