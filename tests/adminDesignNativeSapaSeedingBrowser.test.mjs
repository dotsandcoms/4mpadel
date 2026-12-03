import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixtureUrl = 'http://localhost/native-sapa-seeding-fixture';
const fixture = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import Preparation from './src/pages/admin-preview/tournament/Preparation.jsx';
  import './src/pages/AdminPreview.css';
  import './src/pages/admin-preview/tournament/TournamentWorkspace.css';

  const divisionId = 'synthetic-division';
  const registration = (id, one, two) => ({ id, division_id: divisionId, full_name: one, partner_name: two,
    email: one.toLowerCase() + '@fixture.invalid', partner_email: two.toLowerCase() + '@fixture.invalid', payment_status: 'paid' });
  const registrations = [registration('entry-a', 'Adele', 'Brady'), registration('entry-b', 'Casey', 'Drew')];
  const players = registrations.flatMap((row, i) => [row.email, row.partner_email].map((email, index) => ({ id: 10 + 2 * i + index, email, points: 9999 })));
  const edition = { category: 'men', edition: '2026-11-28', editionRevision: 4, reviewToken: 'exact-fixture-review', entries: [
    { registrationId: 'entry-a', points: 375.25, players: [
      { playerId: '9007199254740993', status: 'ranked', points: 375.25 }, { playerId: '11', status: 'unranked', points: 0 }] },
    { registrationId: 'entry-b', points: 0, players: [
      { playerId: null, status: 'unmatched', points: 0 }, { playerId: null, status: 'ambiguous', points: 0 }] },
  ] };
  function Fixture() {
    const [workspace, setWorkspace] = useState('divisions');
    const [confirmation, setConfirmation] = useState({ division_id: divisionId, revision: 7, players_confirmed_at: '2026-11-27', players_valid: true,
      format_confirmed_at: '2026-11-27', configuration: { format: 'knockout', ...(window.mode === 'confirmed-source' ? { ranking_source: 'active' } : {}) },
      review: { excluded: [], exceptions: {}, seeds: [] } });
    const [error, setError] = useState('');
    const data = { event: { id: 19, event_name: 'Local seeding rehearsal', is_visible: true }, settings: {},
      hostDrawPreparation: window.mode !== 'platform', divisions: [{ id: divisionId, name: 'Open doubles', seeding_ranking_source: 'fourm:sapa-main:men' }],
      players, registrations, confirmations: [confirmation], draws: [], matches: [], entries: [], capabilities: ['players', 'seeds', 'draws'] };
    const client = {
      async reviewNativeSeeding(data, division, source, expected) {
        window.calls.push(['review', division, source, expected]);
        if (source.endsWith(':women')) throw new Error('No 4M SAPA Main edition is published for Women.');
        return edition;
      },
      async confirmNativeSeeding(data, division, configuration, seeds, expected, token) {
        window.calls.push(['confirm', division, configuration, seeds, expected, token]);
        if (window.stale) throw new Error('The 4M ranking changed after review.');
        const { reviewToken, ...frozen } = edition;
        setConfirmation(current => ({ ...current, configuration, revision: expected + 1, seeds_confirmed_at: '2026-11-28',
          review: { ...current.review, seeds, native_seeding: frozen } }));
      },
      async saveDraw(data, division, preview) { window.calls.push(['draw', division, preview]); },
    };
    const act = async (operation) => {
      setError('');
      try { await operation(); return true; }
      catch (issue) { setError(issue.message); return false; }
    };
    return <main className="ap-root"><div className="ap-app"><div className="ap-main"><div className="ap-tournament"><div className="tm-body">
      {error && <p role="alert">{error}</p>}
      <Preparation {...{ data, workspace, client, act }} busy={false} selectedDivision={divisionId} go={setWorkspace} />
    </div></div></div></div></main>;
  }
  createRoot(document.getElementById('root')).render(<Fixture />);
`;

const wait = (page, selector, expected) => page.waitForFunction((selector, text) =>
  [...document.querySelectorAll(selector)].some(node => node.textContent.includes(text)), { polling: 50 }, selector, expected);
async function click(page, label) {
  const button = await page.waitForFunction(label => [...document.querySelectorAll('button')].find(node =>
    !node.disabled && (node.textContent.trim() === label || node.getAttribute('aria-label') === label)), { polling: 50 }, label);
  await button.asElement().click();
}
async function choose(page, name, option) {
  await click(page, name);
  const choice = await page.waitForFunction(option => [...document.querySelectorAll('[popover]:popover-open [role=option]')]
    .find(node => node.textContent.trim() === option), { polling: 50 }, option);
  await choice.asElement().click();
}
const isDisabled = (page, label) => page.evaluate(label => [...document.querySelectorAll('button')]
  .find(node => node.textContent === label)?.disabled, label);

test('New Admin draws use a reviewed 4M SAPA edition', async t => {
  const built = await build({
    stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife',
    jsx: 'automatic', outfile: 'fixture.js', define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'local-only', setup(builder) {
      builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'unused', namespace: 'fixture' }));
      builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({ contents: 'export const supabase={};export const isSupabaseConfigured=()=>false;' }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());

  async function withPage(mode, width, assertions) {
    const page = await browser.newPage();
    const errors = [];
    const external = [];
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.setViewport({ width, height: 850 });
      await page.setRequestInterception(true);
      page.on('request', request => {
        if (request.url() === fixtureUrl) request.respond({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>' });
        else { external.push(request.url()); request.abort(); }
      });
      await page.goto(fixtureUrl);
      await page.evaluate(mode => { window.mode = mode; window.calls = []; }, mode);
      await page.addStyleTag({ content: built.outputFiles.find(file => file.path.endsWith('.css')).text });
      await page.addScriptTag({ content: built.outputFiles.find(file => file.path.endsWith('.js')).text });
      await wait(page, 'h3', 'Seed order');
      await assertions(page);
      assert.deepEqual(errors, []);
      assert.equal(external.some(url => /rankedin/i.test(url)), false);
    } finally { await page.close(); }
  }

  await t.test('uses the division default, preserves manual choices, and generates from frozen exact points', () => withPage('host', 390, async page => {
    await wait(page, 'button[aria-label="Ranking source"]', '4M SAPA Main · Men');
    assert.equal(await isDisabled(page, 'Confirm seeds'), true);
    assert.equal(await page.$eval('.tm-body td:nth-child(3)', cell => cell.textContent.trim()), '—');
    await click(page, 'Review 4M edition');
    await wait(page, '[role=status]', '28 Nov 2026');
    await wait(page, 'tbody', 'Brady · Unranked · 0 points');
    await wait(page, 'tbody', 'Casey · Profile not matched · 0 points');
    await wait(page, 'tbody', 'Drew · Multiple profile matches · 0 points');
    assert.equal(await page.$eval('.tm-body', node => node.clientWidth >= node.scrollWidth), true);
    assert.deepEqual(await page.evaluate(() => window.calls), [['review', 'synthetic-division', 'fourm:sapa-main:men', 7]]);
    await click(page, 'Move Casey / Drew up');
    await choose(page, 'Number of seeded teams', '1 seeded teams');
    await click(page, 'Confirm seeds');
    await wait(page, '[role=status]', 'Confirmed edition');
    const confirmation = await page.evaluate(() => window.calls.find(row => row[0] === 'confirm'));
    assert.equal(confirmation[2].seeded_team_count, 1);
    assert.deepEqual(confirmation.slice(3), [['entry-b', 'entry-a'], 7, 'exact-fixture-review']);
    assert.equal(await isDisabled(page, 'Confirm seeds'), true);
    await click(page, 'Open draw');
    await wait(page, '.tm-draw-summary', '4M SAPA Main · Men · 28 Nov 2026');
    await click(page, 'Generate draw preview');
    await click(page, 'Save draft');
    const draw = await page.evaluate(() => window.calls.find(row => row[0] === 'draw')[2]);
    assert.deepEqual(draw.entries.map(entry => [entry.source_registration_id, entry.seeding_value, entry.player_one_id]),
      [['entry-b', 0, null], ['entry-a', 375.25, '9007199254740993']]);
    assert.equal(await page.evaluate(() => window.calls.filter(row => row[0] === 'review').length), 1);
  }));

  await t.test('no edition, source and format changes, and a stale server review keep confirmation closed', () => withPage('platform', 1280, async page => {
    await choose(page, 'Ranking source', '4M SAPA Main · Women');
    await click(page, 'Review 4M edition');
    await wait(page, '[role=alert]', 'No 4M SAPA Main edition is published');
    assert.equal(await isDisabled(page, 'Confirm seeds'), true);
    await choose(page, 'Ranking source', '4M SAPA Main · Men');
    await click(page, 'Review 4M edition');
    await wait(page, '[role=status]', 'Edition ready to confirm');
    await choose(page, 'Competition format', 'Groups + knockout');
    assert.equal(await isDisabled(page, 'Confirm seeds'), true);
    await click(page, 'Review 4M edition');
    await wait(page, '[role=status]', 'Edition ready to confirm');
    await page.evaluate(() => { window.stale = true; });
    await click(page, 'Confirm seeds');
    await wait(page, '[role=alert]', 'Refresh the tournament and review the 4M edition again');
    assert.equal(await isDisabled(page, 'Confirm seeds'), true);
  }));

  await t.test('an existing confirmed source takes precedence over the division default', () => withPage('confirmed-source', 1280, async page => {
    await wait(page, 'button[aria-label="Ranking source"]', 'Active player profile ranking');
    assert.deepEqual(await page.evaluate(() => window.calls), []);
  }));
});
