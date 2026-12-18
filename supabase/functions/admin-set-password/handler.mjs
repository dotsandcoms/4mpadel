import { playerPasswordError } from '../_shared/player-password.mjs';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
const normalize = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const auth = { persistSession: false, autoRefreshToken: false };

async function findLogin(admin, email) {
  const perPage = 1000;
  for (let page = 1; ; page++) {
    const { data, error } = await admin.listUsers({ page, perPage });
    if (error || !Array.isArray(data?.users)) throw new Error('Login lookup failed');
    const user = data.users.find(user => normalize(user.email) === email);
    if (user) return user;
    if (data.users.length < perPage && !data.nextPage) return null;
  }
}

/** @param {{createClient: Function, url: string, key: string, serviceKey: string}} dependencies */
export function createPasswordHandler({ createClient, url, key, serviceKey }) {
  return async request => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'POST') return reply({ error: 'Use POST.' }, 405);
    const bearer = request.headers.get('authorization');
    if (!/^Bearer \S+$/i.test(bearer || '')) return reply({ error: 'Sign in again.' }, 401);
    if (!url || !key || !serviceKey) return reply({ error: 'Account management is unavailable.' }, 503);
    try {
      const caller = createClient(url, key, { global: { headers: { Authorization: bearer } }, auth });
      const identity = await caller.auth.getUser(bearer.slice(7));
      const actor = identity.data?.user;
      if (identity.error || !actor?.id || actor.is_anonymous || !actor.email || !actor.email_confirmed_at) {
        return reply({ error: 'Sign in again.' }, 401);
      }
      const [active, grant] = await Promise.all([
        caller.rpc('account_is_active'),
        caller.rpc('is_super_admin', { user_email: actor.email }),
      ]);
      if (active.error || active.data !== true || grant.error || grant.data !== true) {
        return reply({ error: 'A super admin is required.' }, 403);
      }

      const body = await request.json().catch(() => null);
      const email = normalize(body?.email);
      const { newPassword, playerId, createIfMissing = false } = body || {};
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof newPassword !== 'string' || !newPassword
        || typeof createIfMissing !== 'boolean' || (createIfMissing && playerId !== undefined)) {
        return reply({ error: 'Check the email and password.' }, 400);
      }

      // Only the organisation registration form requests creation. Never
      // overwrite an existing login as a side effect of creating an owner.
      if (createIfMissing) {
        const admin = createClient(url, serviceKey, { auth }).auth.admin;
        const created = await admin.createUser({ email, password: newPassword, email_confirm: true });
        if (created.error || !created.data?.user?.id) return reply({ error: 'Could not create a new owner login. Check whether the email is already registered.' });
        return reply({ userId: created.data.user.id, created: true, message: 'Account created successfully.' });
      }

      const issue = playerPasswordError(newPassword);
      if (issue) return reply({ code: 'PASSWORD_REJECTED', error: issue });
      // Older PlayerManager clients send only an email. Require one exact
      // profile in both flows and bind the current drawer to its reviewed ID.
      const literal = email.replace(/[\\%_]/g, '\\$&');
      const [profile, protectedLogin] = await Promise.all([
        caller.from('players').select('id,email,account_type').ilike('email', literal).maybeSingle(),
        caller.rpc('is_super_admin', { user_email: email }),
      ]);
      const player = profile.data;
      if (profile.error || !player?.id || normalize(player.email) !== email
        || (playerId !== undefined && String(player.id) !== String(playerId))) {
        return reply({ code: 'PLAYER_CHANGED', error: 'Reopen the selected player and check their email.' });
      }
      if (player.account_type !== 'player' || protectedLogin.error || protectedLogin.data !== false || normalize(actor.email) === email) {
        return reply({ code: 'PROTECTED_ACCOUNT', error: 'This account cannot be reset from Players.' });
      }
      const admin = createClient(url, serviceKey, { auth }).auth.admin;
      const login = await findLogin(admin, email);
      if (!login?.id) return reply({ code: 'NO_LOGIN', error: 'No login found. Send the player a login invite first.' });
      const updated = await admin.updateUserById(login.id, { password: newPassword });
      if (['weak_password', 'same_password'].includes(updated.error?.code)) {
        return reply({ code: 'PASSWORD_REJECTED', error: 'Choose a different password.' });
      }
      if (updated.error || updated.data?.user?.id !== login.id) throw new Error('Unconfirmed change');
      return reply({ playerId: player.id, userId: login.id, created: false, message: 'Password updated successfully.' });
    } catch {
      return reply({ error: 'The account change could not be confirmed.' }, 502);
    }
  };
}
