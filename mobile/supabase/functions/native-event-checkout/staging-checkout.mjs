const stagingProject = 'cefmzkwabdqqoagxhekc';
const stagingUrl = 'https://cefmzkwabdqqoagxhekc.supabase.co';
const payerIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fixtureSlug = /^paid-rehearsal-([a-z0-9]+(?:-[a-z0-9]+)*)$/;
export const stagingGatewayReference = /^MOBILE-[A-Z0-9][A-Z0-9-]{0,35}-\d{23}$/;

export function paidStagingCheckout(env) {
  const url = env('SUPABASE_URL');
  const deployment = env('DENO_DEPLOYMENT_ID');
  const project = deployment?.split('_')[0];
  const configuredEventId = env('FOURM_PAID_STAGING_EVENT_ID');
  const payerId = env('FOURM_PAID_STAGING_PAYER_ID');

  const namesStaging = /^https?:\/\/cefmzkwabdqqoagxhekc\.supabase\.co(?=[/:?#]|$)/i.test(url ?? '');
  if (!namesStaging && project !== stagingProject && configuredEventId === undefined && payerId === undefined) {
    return null;
  }

  const eventId = Number(configuredEventId);
  const secret = env('PAYSTACK_SECRET_KEY_TEST');
  if (url !== stagingUrl || (deployment !== undefined && project !== stagingProject)
    || !/^[1-9]\d*$/.test(configuredEventId ?? '') || !Number.isSafeInteger(eventId)
    || !payerIdPattern.test(payerId ?? '') || !/^sk_test_[A-Za-z0-9]+$/.test(secret ?? '')) {
    throw new Error('Test event checkout is unavailable.');
  }
  return { eventId, payerId, secret };
}

export function stagingCheckoutContact(event) {
  const namespace = fixtureSlug.exec(event.slug ?? '')?.[1];
  if (!namespace || event.is_visible !== true || event.is_manual !== true || event.sanction_status !== 'approved'
    || event.registration_access !== 'code' || event.allow_payments !== true || event.payment_method !== 'platform'
    || event.weekly_payment_policy === 'allow_reserve' || event.is_weekly || event.is_quick_event || event.series_id
    || event.paystack_subaccount_checkout === true) {
    return null;
  }
  const contact = new RegExp('^rehearsal-' + namespace + '-(00[1-9]|0[1-9][0-9]|1[0-8][0-9]|19[0-6])@example[.]test$');
  return email => typeof email === 'string' && contact.test(email);
}

export function isStagingEntryCart({ eventId, payer, contact, rows, covers }) {
  const entryKey = ({ email, division }) => JSON.stringify([email, division]);
  const entryKeys = new Set(rows.map(entryKey));
  return rows.length > 0 && entryKeys.size === rows.length
    && rows.some(row => row.email === payer)
    && rows.every(row => row.event_id === eventId && contact(row.email)
      && (!row.partner_email || contact(row.partner_email)) && row.registered_by === payer
      && row.payment_status === 'pending' && row.payment_method === 'platform')
    && covers.length === rows.length && new Set(covers.map(entryKey)).size === rows.length
    && covers.every(cover => cover.type === 'entry' && cover.event_id === eventId && entryKeys.has(entryKey(cover)));
}
