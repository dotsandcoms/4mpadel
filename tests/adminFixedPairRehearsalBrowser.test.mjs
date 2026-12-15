import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixedSchedule = 'tm_host_fixed_court_schedule';
const fixedDraw = 'tm_host_fixed_draw_preparation';
const oldSchedule = 'tm_host_schedule';
const oldDraw = 'tm_host_draw_preparation';
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { MemoryRouter } from 'react-router-dom';
  import TournamentWorkspace from './src/pages/admin-preview/tournament/TournamentWorkspace.jsx';
  import { createTournamentClient } from './src/pages/admin-preview/tournament/rpcClient.js';

  const actor = { id: 'fictional-organiser' };
  const hostEvent = { id: window.eventId, organisationId: 'fixture-organisation' };
  const sessionId = 'fixture-session';
  const scopeId = window.foreignScope ? 'org:another-organisation' : 'org:fixture-organisation';
  const event = { ...hostEvent, event_name: 'Fictional staging tournament', is_manual: true, is_visible: true,
    start_date: '2035-05-17', end_date: '2035-05-18' };
  let snapshot = { event, organisationId: hostEvent.organisationId, hostDrawPreparation: true, hostSchedule: true,
    settingsRevision: 9, sourceFingerprint: 'a'.repeat(32), settings: {}, schedule: null,
    playDays: [{ event_id: event.id, play_date: '2035-05-17', start_time: '08:00:00', end_time: '18:00:00',
      courts_count: 4, is_active: true }], capabilities: ['draws','schedule','host_schedule_settings'],
    divisions: [], draws: [], matches: [], sets: [], standings: [], confirmations: [] };
  const claims = () => ({ sub: actor.id, session_id: window.wrongSession ? 'other-session' : sessionId,
    role: window.rpcRole || 'authenticated' });
  const auth = {
    getUser: async () => ({ data: { user: actor } }),
    getClaims: async () => ({ data: { claims: claims() } }),
  };
  if (window.missingClaims) delete auth.getClaims;
  const client = {
    supabaseUrl: window.projectUrl, auth,
    async rpc(name, payload) {
      window.calls.push([name, payload]);
      if (payload.p_event !== event.id || payload.p_organisation !== hostEvent.organisationId) {
        throw new Error('Wrong fixture event or organisation');
      }
      const action = payload.p_action;
      const fixedSchedule = name === 'tm_host_fixed_court_schedule';
      const fixedDraw = name === 'tm_host_fixed_draw_preparation';
      if (fixedSchedule && ['old','very-old'].includes(window.mode)) {
        return { error: { code:'PGRST202', message:'Could not find the staging schedule function in the schema cache' } };
      }
      if (fixedSchedule && window.mode === 'missing-helper') {
        return { error: { code:'42883', message:'function private.tm_fixed_schedule_settings(bigint, jsonb) does not exist' } };
      }
      if (name === 'tm_host_schedule' && window.mode === 'very-old') {
        return { error: { code:'PGRST202', message:'Could not find the legacy schedule function.' } };
      }
      if (fixedDraw && window.mode === 'partial' || fixedSchedule && window.mode === 'disappeared') {
        return { error: { code:'PGRST202', message:'The rehearsal alias is unavailable' } };
      }
      if (fixedSchedule && window.mode === 'denied') {
        return { error: { code:'42501', message:'Current owner or admin access to this tournament is required' } };
      }
      if (action === 'snapshot') {
        if (fixedSchedule && window.mode === 'foreign-event') {
          return { data: { ...snapshot, event: { ...event, id: event.id + 1 } } };
        }
        if (fixedDraw && window.mode === 'foreign-draw') {
          return { data: { ...snapshot, organisationId:'wrong-organisation' } };
        }
        if (name === 'tm_host_draw_preparation' && window.mode === 'very-old') {
          return { data: { ...snapshot, hostSchedule:false, capabilities:['host_players_review','seeds','draws'] } };
        }
        return { data: snapshot };
      }
      if (action === 'confirm') {
        return { data: { eventId: event.id, organisationId: hostEvent.organisationId, action,
          divisionId: payload.p_payload.p_division } };
      }
      if (action !== 'save_availability') throw new Error('Unexpected fixture write');
      const revision = snapshot.settingsRevision + 1;
      snapshot = { ...snapshot, playDays: [...snapshot.playDays, ...payload.p_payload.p_days],
        sourceFingerprint: 'b'.repeat(32), settingsRevision: revision };
      return { data: { eventId: event.id, organisationId: hostEvent.organisationId, action, status:'saved', revision } };
    },
  };
  const session = { user: actor, access_token: 'fixture.' + btoa(JSON.stringify({ session_id: sessionId })) + '.signature' };
  if (window.clientOnly) {
    const tournament = createTournamentClient(client, { userId: actor.id, sessionId, hostEvent, scopeId });
    window.load = () => tournament.load(event.id);
    window.confirm = () => tournament.confirm({ event, confirmations: [] }, 'fixture-division', 'players', {});
  } else {
    createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={['/?event=' + event.id + '&workspace=details']}>
      <TournamentWorkspace client={client} session={session} hostEvent={hostEvent} returnHref="/event" scopeId={scopeId} />
    </MemoryRouter>);
  }
`;

const staging = 'https://cefmzkwabdqqoagxhekc.supabase.co';
const live = 'https://uzglrpbixubfijvjbtgz.supabase.co';
const methods = page => page.evaluate(() => window.calls.map(([name, payload]) => [name, payload.p_action]));
const alert = (page, message) => page.waitForFunction(message =>
    [...document.querySelectorAll('[role="alert"]')].some(node => node.textContent.includes(message)), {}, message);
const click = (page, label) => page.evaluate(label => {
    const button = [...document.querySelectorAll('button')].find(node => node.textContent.trim() === label && !node.disabled);
    if (!button) throw new Error('Missing actionable button: ' + label);
    button.click();
}, label);

async function compileFixture(fixedPairEvent, rehearsal = true) {
    const { outputFiles } = await build({
        stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife',
        jsx: 'automatic', loader: { '.css': 'empty' },
        define: { 'import.meta.env': JSON.stringify({
            VITE_ADMIN_REHEARSAL: rehearsal, VITE_ADMIN_REHEARSAL_FIXED_PAIR_EVENT_ID: fixedPairEvent,
        }) }, plugins: [{ name: 'fixture-only', setup(builder) {
            builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'unused', namespace: 'fixture' }));
            builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({ contents: 'export const supabase={};export const isSupabaseConfigured=()=>false;' }));
        } }],
    });
    return outputFiles[0].text;
}

test('protected staging opts into both real tournament client aliases only after scoped verification', async t => {
    const script = await compileFixture('899123456');
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    async function withPage(scenario, verify, fixtureScript = script) {
        const page = await browser.newPage();
        try {
            page.setDefaultTimeout(6000);
            await page.setRequestInterception(true);
            page.on('request', request => request.abort().catch(() => {}));
            await page.setContent('<div id="root"></div>');
            await page.evaluate(config => Object.assign(window, config), {
                calls: [], mode: 'fixed', eventId: 899123456, projectUrl: staging, ...scenario,
            });
            await page.addScriptTag({ content: fixtureScript });
            await verify(page);
        } finally { await page.close(); }
    }

    await t.test('even a separately compiled rehearsal flag cannot opt a legacy calendar event into the aliases', async () => {
        const legacyScript = await compileFixture('9951');
        await withPage({ eventId: 9951, clientOnly: true }, async page => {
            await page.evaluate(() => window.load());
            assert.deepEqual(await methods(page), [[oldSchedule,'snapshot']]);
        }, legacyScript);
    });

    await t.test('the actual play-day form saves and reloads through the fixed schedule gateway', () => withPage({}, async page => {
        await page.waitForSelector('input[type=date]');
        await page.$eval('input[type=date]', node => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, '2035-05-18');
            node.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await click(page, 'Add play day');
        await click(page, 'Save availability');
        await page.waitForFunction(() => [...document.querySelectorAll('[role="status"]')]
            .some(node => node.textContent.includes('Playing days and court availability saved')));
        assert.deepEqual(await methods(page), [[fixedSchedule,'snapshot'], [fixedDraw,'snapshot'],
            [fixedSchedule,'save_availability'], [fixedSchedule,'snapshot'], [fixedDraw,'snapshot']]);
    }));

    await t.test('the real client blocks a draw write before discovery, then uses the verified draw alias', () => withPage({ clientOnly:true }, async page => {
        await assert.rejects(page.evaluate(() => window.confirm()), /Load the authorised staging tournament/);
        assert.deepEqual(await methods(page), []);
        await page.evaluate(() => window.load());
        await page.evaluate(() => window.confirm());
        assert.deepEqual(await methods(page), [[fixedSchedule,'snapshot'], [fixedDraw,'snapshot'], [fixedDraw,'confirm']]);
    }));

    for (const [label, config, expected, response] of [
        ['staging without the fixed schedule', { mode:'old' }, [[fixedSchedule,'snapshot']], 'unavailable on this connection'],
        ['an older non-enrolled event keeps the legacy read fallback', { eventId:899123457, mode:'very-old' },
            [[oldSchedule,'snapshot'],[oldDraw,'snapshot']], 'available'],
        ['a different event', { eventId:899123457 }, [[oldSchedule,'snapshot']], 'available'],
        ['a live database connection', { projectUrl:live }, [[oldSchedule,'snapshot']], 'available'],
        ['an unrelated organisation', { foreignScope:true }, [], 'authorised organisation workspace'],
        ['a wrong authenticated session', { wrongSession:true }, [], 'Tournament context changed'],
        ['a service role claim', { rpcRole:'service_role' }, [], 'Tournament context changed'],
        ['missing session middleware', { missingClaims:true }, [], 'Tournament context changed'],
        ['a non-admin host role', { mode:'denied' }, [[fixedSchedule,'snapshot']], 'Current owner or admin access'],
        ['a response for the wrong event', { mode:'foreign-event' }, [[fixedSchedule,'snapshot']], 'did not match the reviewed event'],
        ['a response for a different draw organisation', { mode:'foreign-draw' }, [[fixedSchedule,'snapshot'],[fixedDraw,'snapshot']], 'Could not verify the staging draw'],
        ['a partially installed alias pair', { mode:'partial' }, [[fixedSchedule,'snapshot'], [fixedDraw,'snapshot']], 'Could not verify the staging draw'],
        ['a missing helper inside the schedule alias', { mode:'missing-helper' }, [[fixedSchedule,'snapshot']], 'unavailable on this connection'],
    ]) {
        await t.test(label, () => withPage(config, async page => {
            if (response === 'available') await page.waitForFunction(() => document.querySelector('.tm-tabs'));
            else await alert(page, response);
            assert.deepEqual(await methods(page), expected);
        }));
    }

    await t.test('the enrolled event cannot save using the old draw gateway', () => withPage({ clientOnly:true, mode:'old' }, async page => {
        await assert.rejects(page.evaluate(() => window.load()), /unavailable on this connection/);
        await assert.rejects(page.evaluate(() => window.confirm()), /Load the authorised staging tournament/);
        assert.deepEqual(await methods(page), [[fixedSchedule,'snapshot']]);
    }));

    await t.test('an ordinary Admin build ignores the staging event option', async () => {
        const ordinaryScript = await compileFixture('899123456', false);
        await withPage({ clientOnly:true }, async page => {
            await page.evaluate(() => window.load());
            assert.deepEqual(await methods(page), [[oldSchedule,'snapshot']]);
        }, ordinaryScript);
    });

    await t.test('a session change after loading prevents the draw write', () => withPage({ clientOnly:true }, async page => {
        await page.evaluate(() => window.load());
        await page.evaluate(() => { window.wrongSession = true; });
        await assert.rejects(page.evaluate(() => window.confirm()), /Tournament context changed/);
        assert.deepEqual(await methods(page), [[fixedSchedule,'snapshot'], [fixedDraw,'snapshot']]);
    }));

    await t.test('a verified draw alias failure makes no legacy write and requires a fresh snapshot',
        () => withPage({ clientOnly:true }, async page => {
            await page.evaluate(() => window.load());
            await page.evaluate(() => { window.mode = 'partial'; });
            await assert.rejects(page.evaluate(() => window.confirm()), /unavailable on this connection/);
            await assert.rejects(page.evaluate(() => window.confirm()), /Load the authorised staging tournament/);
            assert.deepEqual(await methods(page), [[fixedSchedule,'snapshot'], [fixedDraw,'snapshot'], [fixedDraw,'confirm']]);
        }));

    await t.test('a verified route cannot silently downgrade when staging loses an alias', () => withPage({ clientOnly:true }, async page => {
        await page.evaluate(() => window.load());
        await page.evaluate(() => { window.mode = 'disappeared'; });
        await assert.rejects(page.evaluate(() => window.load()), /unavailable on this connection/);
        await assert.rejects(page.evaluate(() => window.confirm()), /Load the authorised staging tournament/);
        assert.deepEqual(await methods(page), [[fixedSchedule,'snapshot'], [fixedDraw,'snapshot'], [fixedSchedule,'snapshot']]);
    }));
});
