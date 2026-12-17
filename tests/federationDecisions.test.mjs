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
  const activity = [
    { entity_type: 'event', action: 'event.updated', entity_id: '1', organisation_id: 'host',
      created_at: '2025-11-07T10:00:00Z', venue: { from: 'Old Courts', to: 'Central Courts' },
      status: { from: 'rejected', to: 'pending' }, payment_account_number: { from: 'Private data', to: 'Secret' } },
    { entity_type: 'event', action: 'event.updated', entity_id: '1', organisation_id: 'host',
      created_at: '2025-11-01T10:00:00Z', venue: { from: 'Previous request', to: 'Old Courts' } },
  ];
  const client = {
    auth: { getUser: async () => ({ data: session }) }, rpc: async () => ({ data: true }),
    from(table) {
      let rows = { federations: [federation], organisations: [], calendar: events, org_audit_log: activity }[table];
      let patch;
      return {
        select() { return this; }, order() { return this; }, or() { return this; },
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
          return { data: structuredClone(rows[0]) };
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
    assert.match(await page.$eval('.of-requests li', item => item.innerText), /Central Courts · Bronze/);
    await page.click('.of-requests li:last-child button');
    await page.waitForSelector(review);
    assert.equal(await page.$eval(review + ' h3', heading => heading.textContent), 'Regional Padel Open 6');
    const reviewText = () => page.$eval(review, el => el.innerText);
    assert.match(await reviewText(), /at Gold level\?/);
    assert.match(await reviewText(), /4M reviews publication separately/);
    assert.match(await reviewText(), /No amendment is pending/);
    assert.doesNotMatch(await reviewText(), /Old Courts|Submitted|Proposed/);
    await page.keyboard.press('Escape');
    await page.waitForSelector(review, { hidden: true });
    await page.waitForSelector('.of-requests li:last-child button:focus');
    await page.keyboard.press('Enter');
    await page.waitForSelector(review);
    await page.click(review + ' [aria-pressed]:first-child');
    assert.equal(await page.evaluate(() => window.events[5].federation_sanction_status), 'pending');
    await page.click(review + ' .ap-primary');
    await page.waitForFunction(() => document.querySelectorAll('.of-requests li').length === 5);
    assert.deepEqual(await page.evaluate(() => [window.events[5].federation_sanction_status, window.events[5].is_visible]), ['approved', false]);
    await page.click('.ap-review-tabs button:first-child');
    await page.setViewport({ width: 320, height: 720 });
    assert.equal(await page.$eval('.of-table', el => el.scrollWidth <= el.clientWidth), true);
    await page.click('.of-table th:first-child button');
    await page.waitForSelector('.of-table th[aria-sort="ascending"]');
    await page.setViewport({ width: 1280, height: 900 });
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
    assert.match(bronze, /Should SAPA sanction this event at Bronze level\?/);
    assert.match(bronze, /Central Padel Club · Resubmitted/);
    assert.match(bronze, /Approval publishes this event. Review the pending amendment separately/);
    assert.match(bronze, /event dates have passed/);
    assert.match(bronze, /09:00 – 16:00/);
    assert.match(bronze, /Entry fee\s+R\s*250/);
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
          venue: 'New Courts', start_date: '2027-03-21', event_name: window.events[5].event_name,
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
    assert.match(amendment, /3 proposed changes/);
    assert.match(amendment, /Submitted .*14:45/);
    assert.match(amendment, /Current\s+Central Courts\s+Proposed\s+New Courts/);
    assert.match(amendment, /Start date[\s\S]+21 Mar 2027/);
    assert.match(amendment, /Winners/);
    assert.doesNotMatch(amendment, /\[object Object\]|Event name|Approval publishes/);
    assert.equal(await page.$eval(review, el => el.scrollWidth <= el.clientWidth), true);
    await page.keyboard.press('Escape');
    await page.waitForSelector(review, { hidden: true });
    await page.evaluate(() => { window.events[5].pending_changes_status = null; });
    await page.evaluate(() => { window.events.forEach(row => { row.federation_sanction_status = 'approved'; }); window.refresh(); });
    await page.waitForFunction(() => document.body.innerText.includes('No decisions are waiting for review.'));
    assert.deepEqual(errors, []);
  });
