import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminReviewTarget } from '../scripts/build-admin-review.mjs';

const liveProject = 'uzglrpbixubfijvjbtgz';
const rehearsalProject = 'isolatedrehearsal001';
const publicKey = 'sb_publishable_fictional_rehearsal_browser_key';
const rehearsalArgs = ['--rehearsal', rehearsalProject];
const url = project => `https://${project}.supabase.co`;
const env = (project, key = publicKey) => ({ VITE_SUPABASE_URL: url(project), VITE_SUPABASE_ANON_KEY: key });
const legacyKey = (project, role = 'anon') => [
  Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url'),
  Buffer.from(JSON.stringify({ ref: project, role })).toString('base64url'),
  'fictional-signature',
].join('.');

test('the default Admin review build requires the existing live project', () => {
  assert.deepEqual(adminReviewTarget([], env(liveProject)), { rehearsal: false, url: url(liveProject), key: publicKey });
  assert.throws(() => adminReviewTarget([], env(rehearsalProject)), /existing 4M Supabase project/);
});

test('rehearsal needs an explicit isolated reference and an exact Supabase URL', () => {
  assert.deepEqual(adminReviewTarget(rehearsalArgs, env(rehearsalProject)),
    { rehearsal: true, url: url(rehearsalProject), key: publicKey, publicOrigin: null });
  assert.throws(() => adminReviewTarget(['--rehearsal'], env(rehearsalProject)), /isolated Supabase project reference/);
  assert.throws(() => adminReviewTarget(['--unknown', rehearsalProject], env(rehearsalProject)), /isolated Supabase project reference/);
  assert.throws(() => adminReviewTarget(['--rehearsal', liveProject], env(liveProject)), /isolated Supabase project reference/);
  assert.throws(() => adminReviewTarget(rehearsalArgs, env(liveProject)), /exactly match/);
  assert.throws(() => adminReviewTarget(rehearsalArgs, { ...env(rehearsalProject), VITE_SUPABASE_URL: `${url(rehearsalProject)}/rest/v1` }), /exactly match/);
});

test('fixed-pair rehearsal routing is an explicit opt-in for one staging event', () => {
  const staging = 'cefmzkwabdqqoagxhekc';
  const fixedPair = VITE_ADMIN_REHEARSAL_FIXED_PAIR_EVENT_ID => ({ ...env(staging), VITE_ADMIN_REHEARSAL_FIXED_PAIR_EVENT_ID });
  const args = ['--rehearsal', staging];
  for (const id of ['800000000', '899123456', '1099999999']) {
    assert.equal(adminReviewTarget(args, fixedPair(id)).fixedPairEvent, id);
  }
  assert.equal(adminReviewTarget(args, env(staging)).fixedPairEvent, undefined);
  for (const id of ['0', '9951', '0899123456', '8e8', '899123456/899123457', '799999999', '1100000000', '9007199254740993']) {
    assert.throws(() => adminReviewTarget(args, fixedPair(id)), /enrolled 4M Padel Staging event ID/);
  }
  assert.throws(() => adminReviewTarget(rehearsalArgs, { ...env(rehearsalProject), VITE_ADMIN_REHEARSAL_FIXED_PAIR_EVENT_ID: '899123456' }),
    /enrolled 4M Padel Staging event ID/);
  assert.equal(adminReviewTarget([], { ...env(liveProject), VITE_ADMIN_REHEARSAL_FIXED_PAIR_EVENT_ID: '899123456' }).fixedPairEvent, undefined);
});

test('isolated public links require a separate HTTPS website origin', () => {
  const configured = VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN => ({ ...env(rehearsalProject), VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN });
  assert.equal(adminReviewTarget(rehearsalArgs, configured('https://rehearsal.4m.example/')).publicOrigin, 'https://rehearsal.4m.example');
  for (const origin of ['https://4mpadel.co.za', 'https://www.4mpadel.co.za', 'https://4mpadel.co.za.', 'https://4mpadel.vercel.app',
    'https://4madmin.vercel.app', url(rehearsalProject), `${url(rehearsalProject)}.`, 'http://rehearsal.4m.example', 'https://someone@rehearsal.4m.example',
    'https://rehearsal.4m.example/calendar', 'https://rehearsal.4m.example?event=test']) {
    assert.throws(() => adminReviewTarget(rehearsalArgs, configured(origin)), /isolated public website/);
  }
  assert.deepEqual(adminReviewTarget([], { ...env(liveProject), VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN: 'https://rehearsal.4m.example' }),
    { rehearsal: false, url: url(liveProject), key: publicKey });
});

test('both Admin build targets accept only public keys and reject mismatched legacy projects', () => {
  const anonKey = legacyKey(rehearsalProject);
  assert.equal(adminReviewTarget(rehearsalArgs, { VITE_SUPABASE_URL: url(rehearsalProject), VITE_SUPABASE_KEY: anonKey }).key, anonKey);
  for (const [args, project, otherProject] of [[[], liveProject, rehearsalProject], [rehearsalArgs, rehearsalProject, liveProject]]) {
    for (const invalid of [legacyKey(otherProject), legacyKey(project, 'service_role'), 'sb_secret_fictional_privileged_key', 'sb_publishable_no whitespace', 'invalid']) {
      assert.throws(() => adminReviewTarget(args, env(project, invalid)), /public anon or publishable/);
    }
  }
});
