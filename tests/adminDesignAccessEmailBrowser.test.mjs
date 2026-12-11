import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const newEmail = 'court.*_staff%+weekend@example.test';
const existingEmail = 'already.assigned@example.test';
const fixture = `
  import { createRoot } from 'react-dom/client';
  import AccessWorkspace from './src/pages/admin-preview/AccessWorkspace.jsx';
  import './src/pages/AdminPreview.css';

  const operator = { id: 'fixture-platform', email: 'admin@example.test' };
  const state = window.fixture;
  const grant = { email: ${JSON.stringify(existingEmail)}, role: 'custom', allowed_tabs: ['calendar'], module_permissions: {} };
  const tables = { admin_sidebar_permissions: [grant], calendar: [{ id: 42, event_name: 'Fixture Open' }], players: [],
    organisation_members: [
      { user_email: '  ' + ${JSON.stringify(newEmail)}.toUpperCase(), role: 'staff', organisations: { id: 1, name: 'Exact staff membership' } },
      { user_email: 'court.ax_staffb+weekend@example.test', role: 'staff', organisations: { id: 2, name: 'Unrelated membership' } },
    ],
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: state.actor || operator } }) },
    async rpc(name) {
      if (!['account_is_active', 'is_super_admin'].includes(name)) throw new Error('Unexpected RPC');
      return { data: true };
    },
    from(table) {
      let filter, first = 0, last = Infinity, insert;
      const query = {
        select() { return query; },
        order() { return query; },
        abortSignal() { return query; },
        range(start, end) { first = start; last = end + 1; return query; },
        limit(count) { last = count; return query; },
        in(key, values) { filter = row => values.includes(row[key]); return query; },
        regexIMatch(key, value) { filter = row => new RegExp(value, 'i').test(row[key]); return query; },
        insert(values) { insert = values; return query; },
        async maybeSingle() {
          state.calls.push(['insert', table, insert]);
          if (tables[table].some(row => row.email === insert.email)) return { error: { code: '23505' } };
          tables[table].push(insert);
          return { data: { email: insert.email } };
        },
        then(resolve) {
          state.calls.push(['read', table]);
          const rows = tables[table] || [];
          const current = table === 'admin_sidebar_permissions' && state.concurrentGrant ? [...rows, state.concurrentGrant] : rows;
          return Promise.resolve({ data: (filter ? current.filter(filter) : current).slice(first, last) }).then(resolve);
        },
      };
      return query;
    },
  };
  createRoot(document.getElementById('root')).render(<AccessWorkspace session={{ user: operator }}
    permissions={{ role: 'super_admin' }} client={client} />);
`;

async function button(page, label, selector = 'body') {
  await page.waitForFunction((scope, text) => [...document.querySelectorAll(scope + ' button')]
    .some(item => !item.disabled && item.textContent.trim() === text), {}, selector, label);
  await page.$$eval(selector + ' button', (items, text) => items.find(item => !item.disabled && item.textContent.trim() === text).click(), label);
}

async function enter(page, email) {
  await page.locator('dialog[open] input[type=email]').fill(email);
  await page.keyboard.press('Enter');
}

test('New Admin reviews exact-email permissions with synthetic accounts', async t => {
  const bundle = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
    write: false, outdir: 'unused', format: 'iife', jsx: 'automatic', define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'local-only', setup(builder) {
      builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'supabase', namespace: 'fixture' }));
      builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({ contents: 'export const supabase = {}; export const isSupabaseConfigured = () => false;' }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const withPage = async run => {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    try {
      await page.setViewport({ width: 390, height: 844 });
      await page.setContent('<div id="root" class="ap-root"></div>');
      await page.evaluate(() => { window.fixture = { calls: [] }; });
      await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css')).text });
      await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js')).text });
      await button(page, 'Enter sign-in email');
      await page.evaluate(() => { window.fixture.calls = []; });
      await run(page);
    } finally { await page.close(); }
  };
  const review = async page => {
    await enter(page, newEmail.toUpperCase());
    await page.waitForSelector('dialog[open][aria-label="Access & permissions"]');
    const select = label => page.$$eval('dialog[open] label', (labels, name) => [...labels]
      .find(item => item.querySelector('input[type=checkbox]') && item.querySelector('b')?.textContent === name)?.click(), label);
    await select('Event Manager');
    await button(page, 'Edit event access', 'dialog[open]');
    await page.$eval('dialog[open] .ax-picker-results input', input => input.click());
    await button(page, 'Review draft', 'dialog[open]');
  };

  await t.test('typing an email validates it without a name or player lookup and saves only the reviewed event', () => withPage(async page => {
    await enter(page, 'Court Staff');
    await page.waitForSelector('dialog[open] input[aria-invalid=true]:focus');
    assert.match(await page.$eval('dialog[open] [role=alert]', node => node.textContent), /valid sign-in email/);
    await enter(page, existingEmail.toUpperCase());
    await page.waitForFunction(() => document.querySelector('dialog[open] [role=alert]')?.textContent.includes('already has direct permissions'));
    assert.deepEqual(await page.evaluate(() => window.fixture.calls), []);
    await review(page);
    const summary = await page.$eval('section[aria-label="Review direct permissions"]', node => node.textContent);
    assert.ok(summary.includes(newEmail));
    assert.match(summary, /Grant direct access: Event Manager.*Fixture Open/s);
    const editor = await page.$eval('dialog[open]', node => node.textContent);
    assert.match(editor, /Exact staff membership/);
    assert.doesNotMatch(editor, /Unrelated membership/);
    const before = await page.evaluate(() => window.fixture.calls);
    assert.equal(before.some(([action, table]) => action === 'insert' || table === 'players'), false);
    await button(page, 'Confirm permission changes', 'dialog[open]');
    await page.waitForFunction(() => document.body.textContent.includes('Permissions saved.'));
    const calls = await page.evaluate(() => window.fixture.calls);
    const index = calls.findIndex(([action]) => action === 'insert');
    assert.equal(calls.slice(0, index).some(([, table]) => table === 'players'), false);
    assert.deepEqual(calls[index], ['insert', 'admin_sidebar_permissions', {
      email: newEmail, role: 'custom', allowed_tabs: ['event-mgmt'], module_permissions: { 'event-mgmt': { allowedEvents: [42] } },
    }]);
  }));

  await t.test('a changed account or a grant created since review stops the new write', () => withPage(async page => {
    await review(page);
    await page.evaluate(() => { window.fixture.actor = { id: 'different-account', email: 'admin@example.test' }; });
    await button(page, 'Confirm permission changes', 'dialog[open]');
    await page.waitForFunction(() => document.querySelector('dialog[open] [role=alert]')?.textContent.includes('account changed'));
    await page.evaluate(email => {
      window.fixture.actor = null;
      window.fixture.concurrentGrant = { email: email.toUpperCase() };
    }, newEmail);
    await button(page, 'Confirm permission changes', 'dialog[open]');
    await page.waitForFunction(() => document.querySelector('dialog[open] [role=alert]')?.textContent.includes('already has direct permissions'));
    assert.deepEqual(await page.evaluate(() => window.fixture.calls.filter(([action]) => action === 'insert')), []);
  }));
});
