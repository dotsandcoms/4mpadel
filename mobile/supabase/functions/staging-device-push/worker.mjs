const stagingRef = 'cefmzkwabdqqoagxhekc';
const stagingUrl = 'https://' + stagingRef + '.supabase.co';
const publicExpoProject = '3ed962c3-654a-4a9c-8586-3ee01cd6cb10';
const expoEndpoint = 'https://exp.host/--/api/v2/push/';
const operatorHeader = 'x-fourm-staging-push-secret';
const encoder = new TextEncoder();
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const tokenPattern = /^(?:ExpoPushToken|ExponentPushToken)\[[A-Za-z0-9_-]{10,128}\]$/;
const ticketPattern = /^[A-Za-z0-9_-]{1,128}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const operatorPattern = /^[A-Za-z0-9_-]{43,128}$/;
const providerTokenPattern = /^[!-~]{16,256}$/;
const fictionalEmail = /^rehearsal-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9]{3}@example\.test$/;
const maxBodyBytes = 1024;

const states = new Set(['unregistered', 'registered', 'claimed', 'accepted', 'receipt_ok', 'failed', 'uncertain']);
const routines = {
  register: 'register_staging_device_push',
  claim: 'claim_staging_device_push',
  finish: 'finish_staging_device_push',
  status: 'get_staging_device_push',
};

const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const unavailable = () => json({ error: 'The device rehearsal is unavailable.' }, 503);
const unauthorized = () => json({ error: 'Unauthorized.' }, 401);
const invalid = () => json({ error: 'Invalid rehearsal request.' }, 400);

function enabledScope(env) {
  const [project, functionId, version, extra] = (env('DENO_DEPLOYMENT_ID') ?? '').split('_');
  if (env('SUPABASE_URL') !== stagingUrl || project !== stagingRef || !uuid.test(functionId ?? '')
    || !/^[1-9]\d*$/.test(version ?? '') || extra !== undefined) return null;
  const configuredEvent = env('FOURM_STAGING_PUSH_EVENT_ID');
  const eventId = Number(configuredEvent);
  const recipientAuthId = env('FOURM_STAGING_PUSH_RECIPIENT_AUTH_ID');
  const expoProjectId = env('FOURM_STAGING_PUSH_EXPO_PROJECT_ID');
  const tokenHash = env('FOURM_STAGING_PUSH_TOKEN_SHA256');
  if (!/^[1-9]\d*$/.test(configuredEvent ?? '') || !Number.isSafeInteger(eventId)
    || eventId < 800_000_000 || eventId >= 1_100_000_000
    || !uuid.test(recipientAuthId ?? '') || !uuid.test(expoProjectId ?? '')
    || expoProjectId === publicExpoProject || !digestPattern.test(tokenHash ?? '')) return null;
  return { eventId, recipientAuthId, expoProjectId, tokenHash };
}

async function readBody(request) {
  const type = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/json' || Number(request.headers.get('Content-Length')) > maxBodyBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const buffer = new Uint8Array(maxBodyBytes);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > buffer.length) {
        void reader.cancel().catch(() => {});
        return null;
      }
      buffer.set(value, offset);
      offset += value.byteLength;
    }
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset)));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function allowedFields(body, fields) {
  return Object.keys(body).every(key => fields.includes(key));
}

function matchesScope(expected, scope) {
  return expected && typeof expected === 'object' && !Array.isArray(expected)
    && allowedFields(expected, ['eventId', 'recipientAuthId', 'expoProjectId'])
    && expected.eventId === scope.eventId && expected.recipientAuthId === scope.recipientAuthId
    && expected.expoProjectId === scope.expoProjectId;
}

async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

async function matchesDeviceToken(value, scope) {
  if (typeof value !== 'string' || !tokenPattern.test(value)) return false;
  const hash = Array.from(await digest(value), byte => byte.toString(16).padStart(2, '0')).join('');
  return hash === scope.tokenHash;
}

async function matchesOperator(value, secret) {
  if (!operatorPattern.test(value ?? '') || !operatorPattern.test(secret ?? '')) return false;
  const [left, right] = await Promise.all([digest(value), digest(secret)]);
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index];
  return difference === 0;
}

function receipt(scope, result) {
  const { eventId, recipientAuthId, expoProjectId } = scope;
  const { state, ticketId } = result;
  return json({ eventId, recipientAuthId, expoProjectId, state,
    ...(typeof ticketId === 'string' && ticketPattern.test(ticketId) ? { ticketId } : {}) });
}

function getClient(env, createClient, role) {
  const key = env(role === 'service' ? 'SUPABASE_SERVICE_ROLE_KEY' : 'SUPABASE_ANON_KEY');
  if (!key) throw new Error('Database client unavailable');
  return createClient(stagingUrl, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

function dbCall(client, scope) {
  const args = { p_event_id: scope.eventId, p_recipient_id: scope.recipientAuthId, p_expo_project_id: scope.expoProjectId };
  return async (action, additional = {}) => {
    const { data, error } = await client.rpc(routines[action], { ...args, ...additional });
    if (error) throw Object.assign(new Error('Rehearsal database error'), { code: error.code });
    if (!states.has(data?.state)) throw new Error('Unexpected rehearsal status');
    return data;
  };
}

async function expo(fetchProvider, credential, endpoint, body) {
  const response = await fetchProvider(expoEndpoint + endpoint, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('Push service unavailable');
  const result = await response.json();
  if (result?.errors?.length || !result?.data) throw new Error('No push service result');
  return result.data;
}

async function sendOnce(db, scope, credential, fetchProvider) {
  const claim = await db('claim');
  if (claim.state !== 'claimed' || typeof claim.token !== 'string') return receipt(scope, claim);
  if (typeof claim.claimId !== 'string' || !uuid.test(claim.claimId)) return unavailable();
  const finish = (state, ticketId = null) => db('finish', {
    p_claim_id: claim.claimId, p_state: state, p_ticket_id: ticketId,
  });

  let outcome;
  try {
    if (!await matchesDeviceToken(claim.token, scope)) {
      outcome = { state: 'failed', ticketId: null };
    } else {
      const data = await expo(fetchProvider, credential, 'send', [{
        to: claim.token,
        title: '4M push rehearsal',
        body: 'This is a test notification for this device.',
        sound: 'default',
        channelId: 'default',
        data: { type: 'staging_device_push', eventId: scope.eventId },
      }]);
      const ticket = Array.isArray(data) ? data.length === 1 ? data[0] : null : data;
      if (ticket?.status === 'error') {
        outcome = { state: 'failed', ticketId: null };
      } else if (ticket?.status === 'ok' && typeof ticket.id === 'string' && ticketPattern.test(ticket.id)) {
        outcome = { state: 'accepted', ticketId: ticket.id };
      }
    }
  } catch {
    // A provider timeout or lost reply cannot prove that nothing was sent.
  }
  try {
    return receipt(scope, await finish(outcome?.state ?? 'uncertain', outcome?.ticketId));
  } catch {
    // The durable claim stays spent even if the result could not be saved.
    // An exact repeat of the DB operation cannot resubmit to Expo.
    try { return receipt(scope, await finish('uncertain')); }
    catch { return receipt(scope, { state: 'uncertain' }); }
  }
}

async function readStatus(db, scope, checkReceipt, getCredential, fetchProvider) {
  const current = await db('status');
  if (!checkReceipt || current.state !== 'accepted' || !ticketPattern.test(current.ticketId ?? '')
    || !uuid.test(current.claimId ?? '')) return receipt(scope, current);
  const credential = getCredential();
  if (!providerTokenPattern.test(credential ?? '')) return receipt(scope, current);
  try {
    const data = await expo(fetchProvider, credential, 'getReceipts', { ids: [current.ticketId] });
    const item = Object.hasOwn(data, current.ticketId) ? data[current.ticketId] : null;
    if (item?.status === 'ok' || item?.status === 'error') {
      return receipt(scope, await db('finish', {
        p_claim_id: current.claimId,
        p_state: item.status === 'ok' ? 'receipt_ok' : 'failed',
        p_ticket_id: current.ticketId,
      }));
    }
  } catch {
    // Receipt polling may be repeated. It cannot send another message.
  }
  return receipt(scope, current);
}

export function createStagingDevicePushHandler({ env, createClient, fetchProvider }) {
  return async request => {
    const scope = enabledScope(env);
    if (!scope) return unavailable();
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    const body = await readBody(request);
    if (!body) return invalid();

    try {
      const auth = request.headers.get('Authorization');
      const operator = request.headers.get(operatorHeader);
      if (body.action === 'register') {
        if (!allowedFields(body, ['action', 'token', 'expoProjectId']) || body.expoProjectId !== scope.expoProjectId
          || typeof body.token !== 'string' || !tokenPattern.test(body.token)) return invalid();
        if (operator !== null || !auth?.startsWith('Bearer ') || auth.length <= 7) return unauthorized();
        const { data, error } = await getClient(env, createClient, 'auth').auth.getUser(auth.slice(7));
        const user = data?.user;
        if (error || user?.id !== scope.recipientAuthId || user.is_anonymous || !user.email_confirmed_at
          || !fictionalEmail.test(user.email ?? '') || !await matchesDeviceToken(body.token, scope)) return unauthorized();
        const db = dbCall(getClient(env, createClient, 'service'), scope);
        return receipt(scope, await db('register', { p_token: body.token }));
      }
      if (body.action !== 'send' && body.action !== 'status') return invalid();
      if (auth !== null || !await matchesOperator(operator, env('FOURM_STAGING_PUSH_OPERATOR_SECRET'))) return unauthorized();
      if (!matchesScope(body.expectedScope, scope)) return json({ error: 'The expected rehearsal scope does not match.' }, 409);
      const getCredential = () => env('FOURM_STAGING_PUSH_EXPO_ACCESS_TOKEN');
      if (body.action === 'status') {
        if (!allowedFields(body, ['action', 'checkReceipt', 'expectedScope'])
          || (Object.hasOwn(body, 'checkReceipt') && body.checkReceipt !== true)) return invalid();
        return await readStatus(dbCall(getClient(env, createClient, 'service'), scope), scope, body.checkReceipt,
          getCredential, fetchProvider);
      }
      if (!allowedFields(body, ['action', 'confirm', 'expectedScope']) || body.confirm !== true) return invalid();
      const credential = getCredential();
      if (!providerTokenPattern.test(credential ?? '')) return unavailable();
      return await sendOnce(dbCall(getClient(env, createClient, 'service'), scope), scope, credential, fetchProvider);
    } catch (error) {
      if (error?.code === '42501') return unauthorized();
      if (['40001', '23505'].includes(error?.code)) return json({ error: 'This rehearsal state cannot be changed.' }, 409);
      return unavailable();
    }
  };
}
