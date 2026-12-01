import { createClient } from 'npm:@supabase/supabase-js@2';
import { createPadelFetch } from '../_shared/padel-api.mjs';
import { getMatchTeams, getScore } from '../_shared/pro-live-score.mjs';
import { credentialsAvailable } from '../_shared/pro-live-score-push.ts';

const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const providerFetch = createPadelFetch(client);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const stopPattern = /^[a-f0-9]{64}$/;
const appleTokenPattern = /^[a-f0-9]{20,1024}$/;
const reply = (error: string, status: number) => Response.json({ error }, { status });

async function command(action: string, data: Record<string, unknown>, automatic = false) {
  const result = await client.rpc(automatic ? 'pro_live_score_auto_admin' : 'pro_live_score_admin', { p_action: action, p_data: data });
  if (result.error) throw new Error('Live score storage unavailable');
  return result.data === true;
}

async function hashStop(key: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async request => {
  if (request.method !== 'POST') return reply('Method not allowed.', 405);
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return reply('Invalid live score request.', 400);
    }

    if (body.action === 'revoke' || body.action === 'remote_token') {
      if (typeof body.pin !== 'string' || !uuid.test(body.pin)
        || typeof body.stopKey !== 'string' || !stopPattern.test(body.stopKey)) return reply('Invalid live score request.', 400);
      const identity = { pin: body.pin, stopHash: await hashStop(body.stopKey) };
      if (body.action === 'revoke') {
        await command('revoke', identity, true);
        return Response.json({ ok: true });
      }
      if (typeof body.token !== 'string' || !appleTokenPattern.test(body.token)) return reply('Invalid push token.', 400);
      const active = await command('remote_token', { ...identity, token: body.token }, true);
      return Response.json({ active });
    }

    const auth = request.headers.get('Authorization');
    if (!auth?.startsWith('Bearer ')) return reply('Sign in to pin a live score.', 401);
    const { data, error } = await client.auth.getUser(auth.slice(7));
    if (error || !data.user || data.user.is_anonymous) return reply('Sign in to pin a live score.', 401);
    if (typeof body.installation !== 'string' || !uuid.test(body.installation)) return reply('Invalid device.', 400);
    const device = { installation: body.installation, owner: data.user.id };
    if (body.action === 'disable_auto') {
      await command('disable', device, true);
      return Response.json({ enabled: false });
    }
    if (body.action === 'enable_auto' || body.action === 'enable_auto_multi') {
      if (typeof body.token !== 'string' || !appleTokenPattern.test(body.token)
        || typeof body.inputPushToken !== 'boolean') return reply('Invalid push token.', 400);
      if (!credentialsAvailable('ios')) return reply('Automatic followed scores are temporarily unavailable.', 503);
      const claims = await client.auth.getClaims(auth.slice(7));
      const session = claims.data?.claims.session_id;
      if (typeof session !== 'string' || !uuid.test(session)) return reply('Sign in to enable automatic live scores.', 401);
      const enabled = await command(body.action === 'enable_auto_multi' ? 'enable_multi' : 'enable', {
        ...device, startToken: body.token, inputPushToken: body.inputPushToken, session,
      }, true);
      if (!enabled) return reply('Sign in to enable automatic live scores.', 401);
      return Response.json({ enabled: true });
    }

    if (typeof body.pin !== 'string' || !uuid.test(body.pin)) return reply('Invalid live score request.', 400);
    const identity = { ...device, pin: body.pin };

    if (body.action === 'stop') {
      await command('stop', identity);
      return Response.json({ ok: true });
    }
    if (body.action === 'token') {
      if (typeof body.token !== 'string' || !/^(?:[a-f0-9]{20,1024}|(?:ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,128}\])$/i.test(body.token)) return reply('Invalid push token.', 400);
      const active = await command('token', { ...identity, token: body.token });
      return Response.json({ active });
    }

    const automatic = body.action === 'start_opened' || body.action === 'start_opened_multi';
    const multiple = body.action === 'start_multi' || body.action === 'start_opened_multi';
    if ((!automatic && !multiple && body.action !== 'start') || !Number.isSafeInteger(body.match) || body.match <= 0 || body.match > 2147483647
      || !['ios', 'android'].includes(body.platform) || typeof body.stopKey !== 'string' || !stopPattern.test(body.stopKey)) {
      return reply('Invalid live score request.', 400);
    }
    const token = Deno.env.get('PADEL_API_TOKEN');
    if (!token || !credentialsAvailable(body.platform)) return reply('Pinned scores are temporarily unavailable.', 503);
    const [score, teams] = await Promise.all([
      getScore(providerFetch, token, body.match), getMatchTeams(providerFetch, token, body.match),
    ]);
    if (!score || score.status !== 'live' || !teams) return reply('This match does not have a live score to pin.', 409);
    if (automatic && !score.games && !score.sets.length && !score.points) return Response.json({ skipped: 'score' });
    const action = automatic ? 'opened' : 'manual';
    const created = await command(multiple ? `${action}_multi` : action, {
      ...identity, match: body.match, platform: body.platform, teams, stopHash: await hashStop(body.stopKey),
    }, true);
    if (!created) {
      if (automatic) return Response.json({ skipped: 'unavailable' });
      return reply(multiple ? 'This match could not be pinned. It may already have a scorecard.'
        : 'This device already has a score on another account.', 409);
    }
    return Response.json({ score: { ...score, teams } });
  } catch {
    return reply('Pinned scores are temporarily unavailable.', 503);
  }
});
