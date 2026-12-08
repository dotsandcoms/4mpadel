import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import Preparation from './src/pages/admin-preview/tournament/Preparation.jsx';
  import Results from './src/pages/admin-preview/tournament/Results.jsx';
  import { createTournamentClient } from './src/pages/admin-preview/tournament/rpcClient.js';
  import './src/pages/admin-preview/tournament/TournamentWorkspace.css';
  const division = { id: 'division', name: 'Open doubles' };
  const host = window.mode.startsWith('host-');
  const hiddenHost = ['host-hidden', 'host-hidden-draws'].includes(window.mode);
  const names = ['Gold', 'Quartz', 'Amber', 'Jade', 'Coral'];
  const registrations = names.map(name => ({ id: name, division_id: division.id, full_name: name,
    partner_name: name + ' Partner', email: name + '@example.invalid', partner_email: name + '-partner@example.invalid',
    payment_status: 'paid' }));
  const entries = names.map((name, index) => ({ id: name, draw_id: 'draw', group_id: index < 3 ? 'a' : 'b',
    team_name: name, seed_number: index + 1 }));
  const pairings = [['Gold','Quartz'],['Gold','Amber'],['Quartz','Amber'],['Jade','Coral']];
  const matches = pairings.map(([one, two], index) => ({ id: 'match-' + index, draw_id: 'draw', stage: 'group',
    group_id: index < 3 ? 'a' : 'b', status: 'completed', winner_entry_id: one, entry_one_id: one, entry_two_id: two,
    result_summary: [2, 0], updated_at: 'result-' + index, round_number: 1, round_label: 'Group round' }));
  const sets = matches.flatMap((match, index) => [1, 2].map(number => ({ id: match.id + ':' + number,
    match_id: match.id, set_number: number, entry_one_games: 6, entry_two_games: index + 1, is_match_tiebreak: false })));
  const draw = { id: 'draw', event_id: window.mode === 'host-foreign-draw' ? 78 : 77,
    division_id: division.id, draw_kind: 'main', format: 'group_knockout',
    group_count: 2, advancers_per_group: 1, status: 'published', updated_at: 'draw-1',
    scoring_rules: { qualification: { mode: window.mode === 'all' ? 'all' : window.mode.startsWith('fixed') ? 'fixed' : 'best_placed', extras: 1 },
      plate_mode: ['all', 'fixed', 'fixed-reserved'].includes(window.mode) || host ? 'none' : 'double' } };
  const supabase = { auth: { getUser: async () => ({ data: { user: { id: 'operator' } } }) }, rpc: async (name, payload) => {
    window.calls.push([name, payload]);
    return { data: { action: payload.p_action || 'qualify', organisationId: host ? 'host-org' : null, eventId: window.foreign ? 78 : 77,
      divisionId: window.hostForeignDivision ? 'other-division' : division.id, drawId: 'draw' } };
  } };
  const tournament = createTournamentClient(supabase, { userId: 'operator',
    ...(host ? { scopeId: 'org:host-org', hostEvent: { id:77, organisationId:'host-org' } } : {}) });
  function Fixture() {
    const [fresh, setFresh] = useState(false);
    const [error, setError] = useState('');
    const [confirmation, saveConfirmation] = useState({ revision: 1, division_id: division.id,
      configuration: { format: 'group_knockout', groups: 2, advancers: 1 },
      review: { excluded: [], exceptions: {}, seeds: [] } });
    const setup = ['setup', 'host-setup'].includes(window.mode);
    const drawsOnly = ['draws', 'fixed', 'fixed-reserved', 'host-hidden-draws'].includes(window.mode);
    const rankedMatches = window.mode === 'host-incomplete' ? matches.slice(1) : window.mode === 'host-duplicate'
      ? [matches[0], { ...matches[0], id: 'duplicate-pair' }, ...matches.slice(2)] : matches;
    const standings = [{ group_id: 'a', entry_id: 'Gold' }, { group_id: 'b', entry_id: 'Jade' }]
      .map(row => ({ ...row, draw_id: 'draw', position: 1 }));
    const data = { event: { id: 77, is_visible: !hiddenHost,
      cancelled_at: window.mode === 'host-cancelled' ? '2035-01-21T07:00:00Z' : null }, settings: {},
      ...(host ? { hostDrawPreparation: true, organisationId: 'host-org' } : {}),
      capabilities: drawsOnly ? ['draws'] : window.mode === 'host-no-draws' ? ['results'] : ['draws','seeds','results'],
      divisions: [division], draws: setup ? [] : [draw], entries, matches: setup ? [] : rankedMatches,
      sets, standings, confirmations: [confirmation], players: [], registrations,
      groupPlacementReservations: window.mode === 'fixed' ? {} : { draw: { token: fresh ? 'changed-bookings' : 'reviewed-bookings',
        fixtures: { [window.mode === 'fixed-reserved' ? 'r1-m1' : 'r2-m1']: { court_name: 'Court 3', scheduled_start: '2035-01-21T10:00:00Z',
          scheduled_end: '2035-01-21T11:00:00Z', published: true } } } } };
    const client = window.mode === 'setup' ? { async confirm(_data, id, kind, configuration) {
      window.calls.push(['confirm', id, kind, configuration]);
      saveConfirmation(current => ({ ...current, configuration, revision: current.revision + 1 }));
    } } : tournament;
    const act = async operation => {
      try { await operation(); setError(''); window.saved = true; return true; }
      catch (failure) { setError(failure.message); return false; }
    };
    return <main className="ap-tournament">{error && <p role="alert">{error}</p>}{setup || drawsOnly
      ? <Preparation {...{ data, client, act }} selectedDivision={division.id} workspace={setup ? 'divisions' : 'draws'} />
      : <><button onClick={() => setFresh(true)}>Change reserved courts</button>
        <Results {...{ data, client, act, host }} selectedDivision={division.id} /></>}</main>;
  }
  createRoot(document.getElementById('root')).render(<Fixture />);
`;

async function click(page, label) {
  const handle = await page.waitForFunction(text => [...document.querySelectorAll('button')].find(button =>
    !button.disabled && (button.textContent.trim() === text || button.getAttribute('aria-label') === text)), {}, label);
  await handle.asElement().click();
}
async function choose(page, field, option) {
  await click(page, field);
  const handle = await page.waitForFunction(text => [...document.querySelectorAll('[popover]:popover-open [role=option]')]
    .find(node => node.textContent.trim() === text), {}, option);
  await handle.asElement().click();
}

test('assigned Tournament Manager configures and reviews group qualification without falling back to fixed', async t => {
  const code = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() },
    bundle: true, write: false, format: 'iife', jsx: 'automatic', outfile: 'fixture.js', define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'local-only', setup(builder) {
      builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'unused', namespace: 'fixture' }));
      builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({ contents: 'export const supabase={};export const isSupabaseConfigured=()=>false;' }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const verify = async (mode, assertions) => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    try {
      await page.setViewport({ width: 390, height: 850 });
      await page.setRequestInterception(true);
      page.on('request', request => request.url() === 'http://localhost/ranked-review'
        ? request.respond({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width"><div id="root"></div>' })
        : request.abort());
      await page.goto('http://localhost/ranked-review');
      await page.evaluate(mode => { window.calls = []; window.mode = mode; }, mode);
      await page.addStyleTag({ content: code.outputFiles.find(file => file.path.endsWith('.css')).text });
      await page.addScriptTag({ content: code.outputFiles.find(file => file.path.endsWith('.js')).text });
      await assertions(page);
    } finally { await page.close(); }
  };

  await t.test('persists a ranked mode, extra qualifier and reordered tiebreak rules', () => verify('setup', async page => {
    await choose(page, 'Teams advancing', 'Top teams plus best-placed teams');
    await page.$eval('summary', summary => summary.click());
    await click(page, 'Move Set difference up');
    await click(page, 'Confirm format');
    await page.waitForFunction(() => window.calls.length === 1);
    const [action, division, type, configuration] = await page.evaluate(() => window.calls[0]);
    assert.deepEqual([action, division, type], ['confirm', 'division', 'format']);
    assert.equal(configuration.advancers, 1);
    assert.equal(configuration.qualification.mode, 'best_placed');
    assert.equal(configuration.qualification.extras, 1);
    assert.deepEqual(configuration.qualification.rules, ['set_difference', 'won', 'game_difference', 'games_for', 'draw']);
    await page.evaluate(() => {
      const field = [...document.querySelectorAll('label')].find(label => label.textContent === 'Groups').querySelector('input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '1');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForFunction(() => document.body.textContent.includes('Select at least two automatic places'));
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Confirm format').disabled), true);
  }));

  await t.test('an organiser can confirm best-placed qualification rules from division setup', () => verify('host-setup', async page => {
    await choose(page, 'Teams advancing', 'Top teams plus best-placed teams');
    await click(page, 'Confirm format');
    await page.waitForFunction(() => window.saved, { polling: 50 });
    const [[operation, request]] = await page.evaluate(() => window.calls);
    assert.equal(operation, 'tm_host_draw_preparation');
    assert.deepEqual([request.p_organisation, request.p_event, request.p_action], ['host-org', 77, 'confirm']);
    assert.equal(request.p_payload.p_division, 'division');
    assert.equal(request.p_payload.p_kind, 'format');
    assert.deepEqual(request.p_payload.p_payload.qualification, { mode: 'best_placed', extras: 1 });
  }));

  await t.test('reviews all five teams through the ranked RPC with every result version', () => verify('all', async page => {
    await click(page, 'Results & standings');
    await click(page, 'Review elimination bracket');
    await page.click('section[aria-label="Elimination phase"] input[type=checkbox]');
    await click(page, 'Create elimination phase');
    await page.waitForFunction(() => window.saved);
    const [[operation, { p_event, p_payload }]] = await page.evaluate(() => window.calls);
    assert.equal(operation, 'tm_qualify_reviewed');
    assert.equal(p_event, 77);
    assert.deepEqual(new Set(p_payload.p_ranked_qualifiers), new Set(['Gold', 'Quartz', 'Amber', 'Jade', 'Coral']));
    assert.equal(p_payload.p_matches.length, 7);
    assert.equal(Object.keys(p_payload.p_group_versions).length, 4);
    assert.equal(Object.keys(p_payload.p_group_sets).length, 8);
    assert.equal(Object.keys(p_payload.p_group_results).length, 4);
  }));

  await t.test('invalidates a changed reservation and rejects a foreign confirmation receipt', () => verify('best', async page => {
    await click(page, 'Results & standings');
    await click(page, 'Review elimination bracket');
    await click(page, 'Change reserved courts');
    assert.equal(await page.$('section[aria-label="Elimination phase"] input[type=checkbox]'), null);
    await click(page, 'Review elimination bracket');
    await page.click('section[aria-label="Elimination phase"] input[type=checkbox]');
    await page.evaluate(() => { window.foreign = true; });
    await click(page, 'Create elimination phase');
    await page.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('did not match the reviewed qualifiers'));
    const [[operation, { p_payload }]] = await page.evaluate(() => window.calls);
    assert.equal(operation, 'tm_qualify_reviewed');
    assert.equal(p_payload.p_group_booking_token, 'changed-bookings');
    assert.equal(p_payload.p_ranked_qualifiers.length, 3);
    assert.equal(await page.evaluate(() => window.saved), undefined);
  }));

  await t.test('an assigned draw manager can confirm without a Results grant', () => verify('draws', async page => {
    await click(page, 'Review elimination bracket');
    await page.click('section[aria-label="Elimination phase"] input[type=checkbox]');
    await click(page, 'Create elimination phase');
    await page.waitForFunction(() => window.saved);
    const [[operation, { p_payload }]] = await page.evaluate(() => window.calls);
    assert.equal(operation, 'tm_qualify_reviewed');
    assert.equal(p_payload.p_ranked_qualifiers.length, 3);
  }));

  await t.test('a Draws-only assignment still reaches the original simple fixed operation', () => verify('fixed', async page => {
    await click(page, 'Review elimination bracket');
    await page.click('section[aria-label="Elimination phase"] input[type=checkbox]');
    await click(page, 'Create elimination phase');
    await page.waitForFunction(() => window.saved);
    const [[operation, payload]] = await page.evaluate(() => window.calls);
    assert.equal(operation, 'tm_qualify');
    assert.equal(payload.p_event, 77);
    assert.equal(payload.p_matches.length, 1);
    assert.equal(payload.p_matches[0].entry_one_id, 'Gold');
    assert.equal(payload.p_matches[0].entry_two_id, 'Jade');
  }));

  await t.test('a fixed main draw with a booking review uses exact reviewed evidence', () => verify('fixed-reserved', async page => {
    const panel = '[aria-label="Elimination phase"]';
    await click(page, 'Review elimination bracket');
    assert.match(await page.$eval(panel, text => text.textContent), /Court 3/);
    await page.$eval(panel + ' input[type="checkbox"]', input => input.click());
    await click(page, 'Create elimination phase');
    await page.waitForFunction(() => window.saved, { polling: 50 });
    const [[operation, { p_payload }]] = await page.evaluate(() => window.calls);
    assert.equal(operation, 'tm_qualify_reviewed');
    assert.equal(p_payload.p_group_booking_token, 'reviewed-bookings');
    assert.equal(Object.keys(p_payload.p_group_versions).length, 4);
    assert.equal(Object.keys(p_payload.p_group_sets).length, 8);
    assert.deepEqual(p_payload.p_group_results['match-3'], ['b', 'Jade', 'Coral', 'Jade', 'completed', [2, 0]]);
    assert.equal(p_payload.p_ranked_qualifiers, undefined);
  }));

  await t.test('organisers review a best-placed override, bye and reserved court directly from standings', () => verify('host-best', async page => {
    const panel = '[aria-label="Elimination phase"]';
    const confirmation = panel + ' input[type="checkbox"]:not([aria-label])';
    await click(page, 'Results & standings');
    await click(page, 'Override selection');
    assert.deepEqual(await page.$$eval(panel + ' input[aria-label]', inputs => inputs.map(input => [input.getAttribute('aria-label'), input.checked])),
      [['Advance Coral', true], ['Advance Quartz', false]]);
    await page.$eval('[aria-label="Advance Coral"]', input => input.click());
    await page.$eval('[aria-label="Advance Quartz"]', input => input.click());
    await page.type(panel + ' textarea', 'Verified the signed group scorecards.');
    await click(page, 'Review elimination bracket');
    assert.match(await page.$eval(panel, node => node.textContent), /BYE.*Court 3/s);
    assert.equal(await page.$eval(panel, node => node.scrollWidth <= node.clientWidth + 1), true);
    assert.deepEqual(await page.evaluate(() => window.calls), []);
    await click(page, 'Change reserved courts');
    assert.equal(await page.$(confirmation), null);
    await click(page, 'Override selection');
    await page.$eval('[aria-label="Advance Coral"]', input => input.click());
    await page.$eval('[aria-label="Advance Quartz"]', input => input.click());
    await page.type(panel + ' textarea', 'Verified the signed group scorecards.');
    await click(page, 'Review elimination bracket');
    await page.$eval(confirmation, box => box.focus());
    await page.keyboard.press('Space');
    await click(page, 'Create elimination phase');
    await page.waitForFunction(() => window.saved, { polling: 50 });
    const [[operation, request]] = await page.evaluate(() => window.calls);
    assert.equal(operation, 'tm_host_group_qualification');
    assert.deepEqual([request.p_organisation, request.p_event, request.p_action], ['host-org', 77, 'qualify']);
    const review = request.p_payload;
    assert.deepEqual(review.p_ranked_qualifiers, ['Gold', 'Jade', 'Quartz']);
    assert.deepEqual(review.p_ranked_override, { candidate_ids: ['Coral', 'Quartz'], entry_ids: ['Quartz'], reason: 'Verified the signed group scorecards.' });
    assert.equal(review.p_group_booking_token, 'changed-bookings');
    assert.equal(review.p_matches.length, 3);
    const bye = review.p_matches.find(match => match.result_type === 'walkover');
    const final = review.p_matches.find(match => match.key === 'r2-m1');
    assert.equal(bye.winner_entry_id, 'Gold');
    assert.equal(bye.winner_to_match_id, final.id);
    assert.equal(bye.court_name, undefined);
    assert.deepEqual(review.p_group_versions, { 'match-0': 'result-0', 'match-1': 'result-1', 'match-2': 'result-2', 'match-3': 'result-3' });
    assert.deepEqual(review.p_group_sets['match-3:2'], [6, 4, false]);
    assert.deepEqual(review.p_group_results['match-3'], ['b', 'Jade', 'Coral', 'Jade', 'completed', [2, 0]]);
  }));

  await t.test('organiser qualification holds missing or duplicate group pairings before review', async () => {
    for (const mode of ['host-incomplete', 'host-duplicate']) await verify(mode, async page => {
      await click(page, 'Results & standings');
      const panel = '[aria-label="Elimination phase"]';
      assert.match(await page.$eval(panel, text => text.textContent), /Every pair in a group needs a saved match/);
      assert.equal(await page.$(panel + ' button'), null);
      assert.deepEqual(await page.evaluate(() => window.calls), []);
    });
  });

  await t.test('the organiser review is absent for read-only, cancelled and foreign records', async () => {
    for (const mode of ['host-hidden', 'host-hidden-draws', 'host-no-draws', 'host-foreign-draw', 'host-cancelled']) await verify(mode, async page => {
      if (mode !== 'host-hidden-draws') await click(page, 'Results & standings');
      else await page.waitForSelector('[aria-label="Select draw division"]');
      assert.equal(await page.$('[aria-label="Elimination phase"]'), null, mode);
      assert.deepEqual(await page.evaluate(() => window.calls), [], mode);
    });
  });

  await t.test('an organiser never sees a success receipt for another division', () => verify('host-best', async page => {
    await click(page, 'Results & standings');
    await click(page, 'Review elimination bracket');
    await page.$eval('[aria-label="Elimination phase"] input[type="checkbox"]', input => input.click());
    await page.evaluate(() => { window.hostForeignDivision = true; });
    await click(page, 'Create elimination phase');
    await page.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('did not match the reviewed division'), { polling: 50 });
    assert.equal(await page.evaluate(() => window.saved), undefined);
  }));
});
