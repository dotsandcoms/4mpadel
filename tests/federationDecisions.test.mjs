import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

function fixture() {
  const session = { user: { id: 'admin', email: 'admin@example.test' } };
  const federation = { id: 'fed', name: 'South African Padel Association', short_name: 'SAPA', status: 'published',
    slug: 'sapa', verified: true, about: 'Federation profile and membership information.' };
  const events = Array.from({ length: 6 }, (_, i) => ({
    id: i + 1, event_id_text: String(i + 1), federation_id: 'fed', organisation_id: 'host',
    event_name: i === 0 ? 'Spring Open – Ladies Intermediate Tournament' : 'Regional Padel Open ' + (i + 1),
    start_date: '2027-03-1' + i, venue: 'Central Courts', sapa_status: 'Gold',
    federation_sanction_status: 'pending', sanction_status: 'pending', is_visible: false,
  }));
  Object.assign(events[0], {
    start_date: '2025-11-20', end_date: '2025-11-21', start_time: '09:00:00', end_time: '16:00:00',
    sapa_status: 'Bronze', organisations: { name: 'Central Padel Club' }, entry_fee: 250,
    city: 'Pretoria', license_required_default: false, default_match_format: 'Knockout', points: '100',
    sanctioning_details: '<p>Open to all players.</p><script>throw 1</script>',
    pending_changes_status: 'pending', pending_changes: { venue: 'Unapproved venue' },
  });
  Object.assign(events[1], {
    is_league: true, sapa_status: 'Major', points: 2600, is_visible: true, sanction_status: 'approved',
    start_date: '2027-04-03', end_date: '2027-05-29', max_teams_capacity: 8,
    tournament_divisions: [{ id: 'advanced', name: 'Men’s Advanced', entry_fee: 1000 }],
  });
  Object.assign(events[2], {
    start_date: '2026-11-02', tournament_divisions: [
      { id: 'legacy', name: 'Social', ranking_tier_id: 'gold', ranking_category: 4 },
    ],
  });
  events[3].category_fees = { 'Mixed Open': 180 };
  Object.assign(events[4], {
    venue: 'Central Courts / East Courts', venues: ['Central Courts', 'East Courts'],
    entry_fee: 300, tournament_divisions: [
      { id: 'open', name: 'Men’s Open', entry_fee: null, ranking_tier_id: 'gold', ranking_category: 1 },
    ],
  });
  Object.assign(events[5], {
    entry_fee: null, early_bird_fee: 200, early_bird_ends_at: '2027-02-01T12:00:00Z',
    tournament_divisions: [
      { id: 'b', name: 'Mixed Social', sort_order: 2, entry_fee: 0, requested_ranking_category: 2 },
      { id: 'a', name: 'Ladies Intermediate', sort_order: 1, entry_fee: '275.50', ranking_tier_id: 'gold', ranking_category: 3 },
      { id: 'c', name: 'Juniors', sort_order: 3, entry_fee: null },
      { id: 'd', name: 'Inactive', sort_order: 4, entry_fee: 150, is_active: false },
      { id: 'e', name: 'Cancelled', sort_order: 5, entry_fee: 400, cancelled_at: '2026-12-16' },
    ],
  });
  const winners = [
    ['gold', 'Gold', 1, 1000], ['gold', 'Gold', 3, 100, 1], ['gold', 'Gold', 3, 53], ['gold', 'Gold', 4, 25, 1],
    ['silver', 'Silver', 1, 400], ['silver', 'Silver', 2, 64], ['silver', 'Silver', 3, 21],
  ].map(([tier_id, name, category, points, schedule_version = 2]) => ({
    tier_id, category, points, schedule_version, round_code: 'winner',
    ranking_tiers: { code: tier_id, name, is_active: true, revised_from: '2026-12-18' },
  }));
  const activity = [
    { entity_type: 'event', action: 'event.updated', entity_id: '2', organisation_id: 'host',
      created_at: '2026-12-14T01:45:00Z', max_teams_capacity: { from: 16, to: 8 } },
    { entity_type: 'event', action: 'event.updated', entity_id: '2', organisation_id: 'host',
      created_at: '2026-12-13T21:11:00Z', start_date: { from: '2027-05-29', to: '2027-04-03' } },
    { entity_type: 'event', action: 'event.updated', entity_id: '1', organisation_id: 'host',
      created_at: '2025-11-07T10:00:00Z', venue: { from: 'Old Courts', to: 'Central Courts' },
      status: { from: 'rejected', to: 'pending' }, payment_account_number: { from: 'Private data', to: 'Secret' } },
    { entity_type: 'event', action: 'event.updated', entity_id: '1', organisation_id: 'host',
      created_at: '2025-11-01T10:00:00Z', venue: { from: 'Previous request', to: 'Old Courts' } },
  ];
  const client = {
    auth: { getUser: async () => ({ data: session }) },
    rpc: async (name, args) => {
      if (name !== 'admin_review_event_amendment') return { data: true };
      return { data: {
        event_id: args.p_event_id, token: 'a'.repeat(64), fields: { venue: { from: 'Central Courts', to: 'East Courts' } },
        divisions: [
          { action: 'add', name: 'Men’s Open', changes: { entry_fee: { from: null, to: 425 } } },
          { action: 'update', id: 'b', name: 'Mixed Social', changes: { entry_fee: { from: 0, to: 100 } } },
          { action: 'remove', id: 'c', name: 'Juniors' },
        ],
      } };
    },
    from(table) {
      let rows = { federations: [federation], organisations: [], calendar: events, org_audit_log: activity, ranking_points_table: winners }[table];
      let patch, projection;
      return {
        select(fields) { projection = fields; return this; }, order() { return this; }, or() { return this; },
        in(field, values) { rows = rows.filter(row => values.includes(row[field])); return this; },
        limit(count) { rows = rows.slice(0, count); return this; },
        eq(field, value) { rows = rows.filter(row => String(row[field]) === String(value)); return this; },
        is(field) { rows = rows.filter(row => row[field] == null); return this; },
        not(field) { rows = rows.filter(row => row[field] != null); return this; },
        range(offset, end) { rows = rows.slice(offset, end + 1); return this; },
        abortSignal() { return { data: structuredClone(rows) }; },
        update(data) { patch = data; return this; },
        maybeSingle() {
          if (patch) Object.assign(rows[0], patch);
          const data = structuredClone(rows[0]);
          if (data && !projection.includes('tournament_divisions(')) delete data.tournament_divisions;
          return { data };
        },
      };
    },
  };
  return { client, session, events };
}

test('one federation opens a request queue, reviews the selected event and shows outstanding requests first in its profile',
  { timeout: 35000 }, async t => {
    const { outputFiles } = await build({
      bundle: true, write: false, outdir: 'out', platform: 'browser', jsx: 'automatic',
      loader: { '.woff2': 'dataurl', '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty' },
      define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
      plugins: [{ name: 'federation-fixture', setup(builder) {
        builder.onLoad({ filter: /\/supabaseClient\.[jt]s$/ }, () => ({ contents:
          'export const supabase = {}, isSupabaseConfigured = () => true;' }));
      } }],
      stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
        import { createRoot } from 'react-dom/client';
        import './src/HostedAdminReview.css';
        import './src/pages/AdminPreview.css';
        import './src/pages/admin-preview/AdminMobile.css';
        import Workspace from './src/pages/admin-preview/FederationsWorkspace.jsx';
        const { client, session, events } = (${fixture.toString()})();
        window.events = events;
        const root = createRoot(document.getElementById('app'));
        window.refresh = () => {
          const total = events.filter(row => row.federation_sanction_status === 'pending').length
            + events.filter(row => !row.organisation_id && row.pending_changes_status === 'pending').length;
          root.render(<Workspace client={client} session={session} scopeId="all" onReviewed={window.refresh}
            queue={{total, revision:String(total)}} />);
        };
        window.refresh();
      ` },
    });
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewport({ width: 1280, height: 900 });
    await page.setContent('<!DOCTYPE html><div class="ap-root"><div class="ap-app"><main class="ap-main" id="app"></main></div></div>');
    await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
    await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
    await page.waitForSelector('.of-table .ap-tab-count');
    const pendingTab = '.ap-review-tabs button:last-child';
    const review = '.of-decision-review[open]';
    await page.click(pendingTab);
    await page.waitForSelector('.of-federation-queue .of-requests');
    assert.equal(await page.$('.of-table, .ap-filter-bar'), null);
    assert.equal(await page.$$eval('.of-requests li', items => items.length), 6);
    assert.match(await page.$eval('.of-requests li', item => item.innerText), /SAPA tier · Bronze .*Central Courts/);
    await page.click('.of-requests li:last-child button');
    await page.waitForSelector(review);
    assert.equal(await page.$eval(review + ' h3', heading => heading.textContent), 'Regional Padel Open 6');
    const reviewText = () => page.$eval(review, el => el.innerText);
    assert.match(await reviewText(), /SAPA tier\s+Gold\s+Needs approval\s+SAPA sanction/);
    assert.match(await reviewText(), /4M reviews publication separately/);
    assert.match(await reviewText(), /No amendment is pending/);
    assert.doesNotMatch(await reviewText(), /Old Courts|Submitted|Proposed/);
    assert.match(await reviewText(), /Early bird fee per player\s+R\s*200.*until 0?1 Feb 2027.*14:00/);
    const divisionRows = () => page.$$eval('.of-division-fees tbody tr', rows =>
      rows.map(row => [row.cells[0].innerText, row.cells[2].innerText.replace(/\s/g, ' ')]));
    assert.match(await reviewText(), /Category 3 · Intermediate\s+Gold · 53 points for first/);
    assert.match(await reviewText(), /Requested Category 2\s+Winner points unconfirmed/);
    assert.doesNotMatch(await reviewText(), /100 points for first|Cancelled|Inactive/);
    assert.equal(await page.$('.of-sapa-category select'), null);
    assert.deepEqual(await divisionRows(), [
      ['Ladies Intermediate', 'R 275,50'], ['Mixed Social', 'Free'], ['Juniors', 'Not set'],
    ]);
    await page.setViewport({ width: 320, height: 720 });
    assert.equal(await page.$eval(review, el => el.scrollWidth <= el.clientWidth), true);
    await page.click(review + ' [aria-pressed]:first-child');
    await page.evaluate(() => { window.events[5].tournament_divisions[1].entry_fee = 350; });
    await page.click(review + ' .ap-primary');
    await page.waitForSelector(review + ' [role="alert"]');
    assert.match(await reviewText(), /record changed/);
    assert.equal(await page.evaluate(() => window.events[5].federation_sanction_status), 'pending');
    await page.setViewport({ width: 1280, height: 900 });
    await page.keyboard.press('Escape');
    await page.waitForSelector(review, { hidden: true });
    await page.waitForSelector('.of-requests li:last-child button:focus');
    await page.keyboard.press('Enter');
    await page.waitForSelector(review);
    assert.deepEqual((await divisionRows())[0], ['Ladies Intermediate', 'R 350,00']);
    await page.evaluate(() => window.events[5].tournament_divisions.reverse());
    await page.click(review + ' [aria-pressed]:first-child');
    assert.equal(await page.evaluate(() => window.events[5].federation_sanction_status), 'pending');
    await page.click(review + ' .ap-primary');
    await page.waitForFunction(() => document.querySelectorAll('.of-requests li').length === 5);
    assert.deepEqual(await page.evaluate(() => [window.events[5].federation_sanction_status, window.events[5].is_visible]), ['approved', false]);
    for (const [event, expected, category] of [
      [2, ['Men’s Advanced', 'R 1 000,00'], /^Not set$/],
      [3, ['Social', 'Not set'], /Category 4\s+Gold · 25 points for first/],
      [4, ['Mixed Open', 'R 180,00'], /^Not set$/],
      [5, ['Men’s Open', 'R 300,00'], /Category 1 · Open\s+Gold · 1,000 points for first/],
    ]) {
      await page.click(`[aria-label="Review sanction for Regional Padel Open ${event}"]`);
      await page.waitForSelector(review);
      assert.deepEqual(await divisionRows(), [expected]);
      assert.match(await page.$eval('.of-sapa-category', el => el.innerText), category);
      if (event === 2) {
        const league = await reviewText();
        assert.match(league, /SAPA tier\s+Major\s+Needs approval\s+SAPA sanction/);
        assert.match(league, /event is already visible/);
        assert.match(league, /listing shows 2,600 points. No active division/);
        assert.match(league, /SAPA status\s+Pending\s+Event type\s+League/);
        assert.doesNotMatch(league, /Ranking points|points for first|4M reviews publication separately/);
        assert.match(league, /Already saved[\s\S]*Before\s+16\s+After\s+8[\s\S]*Before\s+29 May 2027\s+After\s+0?3 Apr 2027/);
        assert.ok(league.indexOf('Men’s Advanced') < league.indexOf('Already saved'));
      }
      await page.keyboard.press('Escape');
      await page.waitForSelector(review, { hidden: true });
    }
    await page.click('.ap-review-tabs button:first-child');
    await page.setViewport({ width: 320, height: 720 });
    assert.equal(await page.$eval('.of-table', el => el.scrollWidth <= el.clientWidth), true);
    const sort = '.of-table .ap-mobile-sort select';
    await page.waitForSelector(sort, { visible: true });
    await page.select(sort, '0:1');
    await page.waitForSelector('.of-table th[aria-sort="ascending"]');
    await page.focus('.of-table tbody button');
    await page.setViewport({ width: 1280, height: 900 });
    await page.waitForSelector('.of-table th[aria-sort="ascending"]', { visible: true });
    await page.waitForSelector(sort, { hidden: true });
    assert.ok(await page.$('.of-table tbody button:focus'));
    await page.click('.of-table tbody button');
    const profile = '.of-profile-dialog[open]';
    await page.waitForSelector(profile + ' .of-profile-body > .of-profile-decisions[open]:first-child');
    // This profile also includes the host's separate amendment.
    assert.equal(await page.$$eval(profile + ' .of-requests li', items => items.length), 6);
    assert.ok(await page.$(profile + ' [aria-label^="Review amendment for Spring Open"]'));
    assert.doesNotMatch(await page.$eval(profile, el => el.innerText), /No pending requests|Organisation applications/);
    await page.setViewport({ width: 320, height: 720 });
    assert.equal(await page.$eval('.of-profile-body', el => el.scrollWidth <= el.clientWidth), true);
    await page.click(profile + ' .of-requests button');
    await page.waitForSelector(review);
    const bronze = await reviewText();
    assert.match(bronze, /SAPA tier\s+Bronze\s+Needs approval\s+SAPA sanction and publication/);
    assert.match(bronze, /Central Padel Club · Resubmitted/);
    assert.match(bronze, /Approval publishes this event. Review the pending amendment separately/);
    assert.match(bronze, /event dates have passed/);
    assert.match(bronze, /09:00 – 16:00/);
    assert.match(bronze, /Entry fee\s+R\s*250/);
    assert.match(bronze, /Requested divisions\s+None listed/);
    assert.match(bronze, /Before\s+Old Courts\s+After\s+Central Courts/);
    assert.doesNotMatch(bronze, /Private data|Secret|Previous request|Unapproved venue/);
    assert.equal(await page.$eval(review, el => el.scrollWidth <= el.clientWidth), true);
    await page.click(review + ' .of-sanction-terms summary');
    assert.match(await reviewText(), /Open to all players/);
    assert.doesNotMatch(await reviewText(), /<p>|throw 1/);
    await page.keyboard.press('Escape');
    await page.waitForSelector(review, { hidden: true });
    assert.ok(await page.$(profile));
    await page.click('.of-profile-close');
    await page.click(pendingTab);
    assert.equal(await page.$eval('.of-federation-queue', el => el.scrollWidth <= el.clientWidth), true);
    await page.click('.of-requests button');
    await page.waitForSelector(review);
    await page.click(review + ' [aria-pressed]:first-child');
    await page.evaluate(() => { window.events[0].entry_fee = 375; });
    await page.click(review + ' .ap-primary');
    await page.waitForSelector(review + ' [role="alert"]');
    assert.match(await reviewText(), /record changed/);
    assert.equal(await page.evaluate(() => window.events[0].federation_sanction_status), 'pending');
    await page.keyboard.press('Escape');
    await page.waitForSelector(review, { hidden: true });
    await page.click('.of-requests button');
    await page.waitForSelector(review);
    await page.click(review + ' [aria-pressed]:last-child');
    assert.equal(await page.$eval(review + ' .ap-primary', button => button.disabled), true);
    await page.type(review + ' textarea', 'Check the venue');
    await page.evaluate(() => {
      Object.assign(window.events[5], { organisation_id: null, pending_changes_status: 'pending',
        pending_changes_submitted_at: '2026-12-16T12:45:00Z', pending_changes: {
          venue: 'New Courts', start_date: '2027-03-21', sapa_status: 'Silver', event_name: window.events[5].event_name,
          prize_money_breakdown: [{label: 'Winners', amount: 2000}],
        } });
      window.refresh();
    });
    await page.waitForFunction(() => document.querySelector('dialog[open] textarea')?.value === 'Check the venue');
    await page.click(review + ' .of-decision-actions:last-child .ap-secondary');
    await page.waitForSelector('[aria-label="Review amendment for Regional Padel Open 6"]');
    await page.click('[aria-label="Review amendment for Regional Padel Open 6"]');
    await page.waitForSelector(review);
    const amendment = await reviewText();
    assert.match(amendment, /4 proposed changes/);
    assert.match(amendment, /SAPA tier · Venue · Start date · Prize money breakdown/);
    assert.match(amendment, /SAPA tier\s+Current\s+Gold\s+Proposed\s+Silver/);
    assert.match(amendment, /Current event[\s\S]+Ladies Intermediate[\s\S]+Category 3/);
    assert.match(amendment, /Submitted .*14:45/);
    assert.match(amendment, /Current\s+Central Courts\s+Proposed\s+New Courts/);
    assert.match(amendment, /Start date[\s\S]+21 Mar 2027/);
    assert.match(amendment, /Winners/);
    assert.doesNotMatch(amendment, /\[object Object\]|Event name|Approval publishes/);
    assert.equal(await page.$eval(review, el => el.scrollWidth <= el.clientWidth), true);
    await page.keyboard.press('Escape');
    await page.waitForSelector(review, { hidden: true });
    await page.evaluate(() => {
      window.events[5].pending_changes = {
        payload: { venue: 'East Courts' }, removed_division_ids: ['c'],
        divisions: [{ name: 'Men’s Open', entry_fee: 425 }, { id: 'b', name: 'Mixed Social', entry_fee: 100 }],
      };
    });
    await page.locator('[aria-label="Review amendment for Regional Padel Open 6"]').click();
    await page.waitForSelector(review);
    assert.match(await reviewText(), /Venue · Add Men’s Open · Update Mixed Social · Remove Juniors/);
    assert.match(await reviewText(), /Add Men’s Open\s+Ranking category · None submitted/);
    assert.match(await reviewText(), /Update Mixed Social\s+Requested ranking category · 2\s+Entry fee\s+Current\s+R\s*0,00\s+Proposed\s+R\s*100,00/);
    assert.equal(await page.$eval(review, el => el.scrollWidth <= el.clientWidth), true);
    await page.keyboard.press('Escape');
    await page.waitForSelector(review, { hidden: true });
    await page.evaluate(() => { window.events[5].pending_changes_status = null; });
    await page.evaluate(() => { window.events.forEach(row => { row.federation_sanction_status = 'approved'; }); window.refresh(); });
    await page.waitForFunction(() => document.body.innerText.includes('No decisions are waiting for review.'));
    assert.deepEqual(errors, []);
  });

test('SAPA and calendar reviewers see only active categories and approve the reviewed selection', { timeout: 35000 }, async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, outdir: 'out', platform: 'browser', jsx: 'automatic',
    loader: { '.woff2': 'dataurl', '.png': 'empty', '.svg': 'empty', '.jpg': 'empty', '.webp': 'empty' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import './src/HostedAdminReview.css';
      import './src/pages/AdminPreview.css';
      import './src/pages/admin-preview/EventPaymentDialog.css';
      import './src/pages/admin-preview/OrganisationFederationWorkspace.css';
      import Panel from './src/pages/admin-preview/EntityDecisionPanel.jsx';
      const { client, session, events } = (${fixture.toString()})();
      const target = events[5];
      Object.assign(target, { sapa_sanction_key: 'key', sapa_status: 'Silver' });
      target.tournament_divisions.forEach((d, i) => { d.requested_ranking_category = [2,3,1][i] });
      const root = createRoot(document.getElementById('app'));
      client.rpc = async (name, args) => {
        if (name !== 'decide_sapa_sanction') return {data: true};
        window.approved = args;
        return { data: { event_id: '6', status: 'approved', published: true } };
      };
      window.render = platform => root.render(<Panel key={String(platform)} client={client} session={session}
        scopeId="all" kind={platform ? 'organisations' : 'federations'}
        entity={platform ? { id: 'host' } : { id: 'fed', slug: 'sapa', short_name: 'SAPA' }}
        sanctionTarget={platform === 'publication' ? events[4] : platform ? target : null} />);
      window.render(false);
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  await page.setContent('<div class="ap-root"><div class="ap-app"><main class="ap-main of-workspace" id="app"></main></div></div>');
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
  const select = 'select[aria-label="Approved category for Ladies Intermediate"]';
  await page.locator('[aria-label="Review sanction for Regional Padel Open 6"]').click();
  await page.waitForSelector(select);
  assert.match(await page.$eval('.of-approval-summary', el => el.innerText), /SAPA sanction, division categories and publication/);
  assert.match(await page.$eval('.of-sapa-category', el => el.innerText), /Silver · 21 points for first/);
  assert.deepEqual(await page.$$eval('.of-division-fees select', controls => controls.map(el => el.value)), ['3','2','1']);
  await page.setViewport({ width: 320, height: 720 });
  assert.equal(await page.$eval('.of-decision-review', el => el.scrollWidth <= el.clientWidth), true);
  await page.evaluate(() => window.render('publication'));
  await page.waitForSelector('.of-decision-review', { hidden: true });
  await page.waitForSelector('.of-approval-summary');
  assert.match(await page.$eval('.of-approval-summary', el => el.innerText), /SAPA tier\s+Gold\s+Needs approval\s+4M publication/);
  assert.equal(await page.$eval('.of-review-facts', el => el.innerText.match(/East Courts/g)?.length), 1);
  assert.match(await page.$eval('.of-division-fees', el => el.innerText), /Men’s Open[\s\S]*Category 1 · Open/);
  assert.equal(await page.$('.of-division-fees select'), null);
  assert.equal(await page.$eval('.of-decision-actions button', el => el.disabled), true);
  await page.evaluate(() => window.render(true));
  await page.waitForSelector(select);
  await page.select(select, '2');
  assert.match(await page.$eval('.of-sapa-category', el => el.innerText), /Silver · 64 points for first/);
  await page.click('.of-decision-actions [aria-pressed]:first-child');
  await page.click('.of-decision-actions .ap-primary');
  await page.waitForFunction(() => window.approved);
  assert.deepEqual(await page.evaluate(() => window.approved), {
    p_event_id: '6', p_federation_id: 'fed', p_key: 'key', p_approve: true, p_reason: '',
    p_categories: { a: 2, b: 2, c: 1 },
  });
});
