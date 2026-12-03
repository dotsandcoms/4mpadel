import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixtureUrl = 'http://sapa-publication.fixture.invalid/';
const playerId = '9007199254740993';
const csv = `playerId,rank,points\n"${playerId}",1,1284.75\n42,2,0`;

const fixture = `
  import { createRoot } from 'react-dom/client';
  import FederationsWorkspace from './src/pages/admin-preview/FederationsWorkspace.jsx';
  import './src/pages/AdminPreview.css';

  const user = { id: 'ranking-operator', email: 'operator@fixture.invalid' };
  const oldEdition = { category: 'men', edition: '2026-11-17', revision: 1, reference: 'SAPA approval 11-17',
    sourceCount: 3, publishedAt: '2026-11-17T11:00:00Z' };
  const editions = { men: oldEdition, women: null };
  if (window.mode === 'circuits') Object.assign(editions, {
    'broll-men': { ...oldEdition, category: 'broll-men', revision: 3, reference: 'Broll committee 11-17' },
    'broll-women': null,
    'grand-tour-men-35': null, 'grand-tour-men-40': null, 'grand-tour-men-45': null,
    'grand-tour-men-50': null, 'grand-tour-men-55': null,
  });
  if (window.mode === 'partial-backend') editions['broll-men'] = null;
  const names = { '${playerId}': 'Grady Example', '42': 'Molly Player' };
  let lastReview;
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(name) {
      const rows = {
        federations: [{ id: 'sapa', name: 'South African Padel Association', status: 'published' }],
        admin_sidebar_permissions: [{ ...user, allowed_tabs: ['federations'], role: 'custom' }],
        federation_members: [],
      }[name];
      if (!rows) throw new Error('Unexpected table ' + name);
      let offset = 0;
      const query = { select: () => query, order: () => query, ilike: () => query,
        range: first => { offset = first; return query; }, abortSignal: () => query,
        then: resolve => resolve({ data: rows.slice(offset) }) };
      return query;
    },
    async rpc(name, args) {
      window.calls.push([name, args]);
      if (name === 'account_is_active') return { data: !window.revoked };
      if (name === 'is_super_admin') return { data: window.mode !== 'federation-only' };
      if (name === 'get_admin_native_sapa_main_status') {
        if (window.mode === 'old-backend') return { error: { code: 'PGRST202' } };
        return { data: { ...editions } };
      }
      if (name === 'review_native_sapa_main_ranking_edition') {
        const revision = editions[args.p_category]?.revision ?? 0;
        lastReview = { ...args, p_review_key: args.p_category + ':' + revision + ':' + args.p_reference };
        return { data: { category: args.p_category, edition: args.p_edition, reference: args.p_reference,
          revision, sourceCount: args.p_rows.length, reviewKey: lastReview.p_review_key,
          rows: args.p_rows.map(row => ({ ...row, name: names[row.playerId] || 'Synthetic player ' + row.playerId, change: row.rank === 1 ? 2 : null })) } };
      }
      if (name === 'publish_native_sapa_main_ranking_edition') {
        if (JSON.stringify(lastReview) !== JSON.stringify(args)) throw Error('A different ranking edition escaped review');
        const category = args.p_category;
        const previous = editions[category];
        if (window.stale) {
          editions[category] = { ...oldEdition, category, edition: '2026-11-19', revision: (previous?.revision ?? 0) + 1, reference: 'Another approved edition' };
          return { error: { code: '40001', message: 'The edition changed after review.' } };
        }
        const receipt = { category, edition: args.p_edition, reference: args.p_reference,
          revision: (previous?.revision ?? 0) + 1, sourceCount: args.p_rows.length, publishedAt: '2026-11-28T11:00:00Z' };
        editions[args.p_category] = receipt;
        return { data: receipt };
      }
      throw new Error('Unexpected RPC ' + name);
    },
  };
  createRoot(document.getElementById('root')).render(<main className="ap-root"><div className="ap-app"><div className="ap-main">
    <FederationsWorkspace client={client} session={{ user }} scopeId="all" />
  </div></div></main>);
`;

const wait = (page, selector, expected) => page.waitForFunction((selector, text) =>
  [...document.querySelectorAll(selector)].some(node => node.textContent.includes(text)), { polling: 50 }, selector, expected);
async function click(page, label) {
  const button = await page.waitForFunction(label => [...document.querySelectorAll('button')].find(node =>
    !node.disabled && node.textContent.trim() === label), { polling: 50 }, label);
  await button.asElement().click();
}
async function fill(page, selector, value) {
  await page.$eval(selector, (input, next) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}
const calls = (page, method) => page.evaluate(method => window.calls.filter(([name]) => name === method).map(([,args]) => args), method);
const reviewCall = 'review_native_sapa_main_ranking_edition';
const publishCall = 'publish_native_sapa_main_ranking_edition';

test('Official ranking publication in Federations', async t => {
  const built = await build({
    stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true, write: false,
    format: 'iife', jsx: 'automatic', outfile: 'fixture.js', define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'local-fixture-client', setup(builder) {
      builder.onResolve({ filter: /\/(?:supabaseClient|OrganisationHostEventsWorkspace)(?:\.jsx?)?$/ }, args =>
        ({ path: args.path.split('/').pop(), namespace: 'test' }));
      builder.onLoad({ filter: /./, namespace: 'test' }, args => ({ contents: args.path.startsWith('supabaseClient')
        ? 'export const supabase={};export const isSupabaseConfigured=()=>false;' : 'export default ()=>null;' }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());

  async function withPage(mode, width, assertions) {
    const page = await browser.newPage();
    const errors = [];
    const requests = [];
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.setViewport({ width, height: 850 });
      await page.setRequestInterception(true);
      page.on('request', request => {
        requests.push(request.url());
        if (request.url() === fixtureUrl) request.respond({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>' });
        else request.abort();
      });
      await page.goto(fixtureUrl);
      await page.evaluate(mode => { window.mode = mode; window.calls = []; }, mode);
      await page.addStyleTag({ content: built.outputFiles.find(file => file.path.endsWith('.css')).text });
      await page.addScriptTag({ content: built.outputFiles.find(file => file.path.endsWith('.js')).text });
      await wait(page, '.of-table', 'South African Padel Association');
      await assertions(page);
      assert.deepEqual(errors, []);
      assert.equal(requests.some(url => /rankedin/i.test(url)), false);
    } finally { await page.close(); }
  }
  async function prepare(page) {
    await click(page, 'Ranking editions');
    await wait(page, '.ap-sapa-current', 'SAPA approval 11-17');
    await fill(page, 'input[type=date]', '2026-11-28');
    await fill(page, 'input[name=reference]', 'SAPA approval 11-28');
    await fill(page, 'textarea', csv);
  }

  await t.test('an exact validated review can be edited before the separate, deliberate publish', () => withPage('admin', 390, async page => {
    await prepare(page);
    assert.deepEqual(await page.$$eval('.ap-sapa-category option', nodes => nodes.map(node => node.value)), ['men', 'women']);
    await fill(page, 'textarea', 'playerId,rank,points\n9.007e15,1,14');
    await click(page, 'Review standings');
    await wait(page, '[role=alert]', 'needs a valid 4M player ID');
    assert.deepEqual(await calls(page, reviewCall), []);
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'TEXTAREA');

    await fill(page, 'textarea', csv);
    await click(page, 'Review standings');
    await wait(page, 'tbody', 'Grady Example');
    assert.deepEqual(await calls(page, publishCall), []);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'sapa-review-edition');
    assert.equal(await page.$eval('.ap-sapa-editions', node => node.clientWidth >= node.scrollWidth), true);
    assert.deepEqual(await calls(page, reviewCall), [{ p_category: 'men', p_edition: '2026-11-28', p_reference: 'SAPA approval 11-28',
      p_rows: [{ playerId, rank: 1, points: 1284.75 }, { playerId: '42', rank: 2, points: 0 }] }]);

    await click(page, 'Back to editing');
    await fill(page, 'input[name=reference]', 'SAPA signed approval 11-28');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Publish edition')), false);
    await click(page, 'Review standings');
    await wait(page, '.ap-sapa-reference', 'SAPA signed approval 11-28');
    await click(page, 'Publish edition');
    await wait(page, '[role=status]', 'published for 2 players.');
    await wait(page, '.ap-sapa-current', 'SAPA signed approval 11-28');
    assert.deepEqual(await calls(page, publishCall), [{ ...(await calls(page, reviewCall)).at(-1), p_review_key: 'men:1:SAPA signed approval 11-28' }]);
    await click(page, 'Back to Federations');
    await page.waitForFunction(() => document.activeElement.textContent === 'Ranking editions');
  }));

  await t.test('supported circuits have distinct current editions and exactly scoped review and publish', () => withPage('circuits', 320, async page => {
    await prepare(page);
    assert.deepEqual(await page.$$eval('.ap-sapa-category optgroup', groups => groups.map(group => [group.label,
      [...group.children].map(option => option.value)])), [
      ['SAPA Main', ['men', 'women']],
      ['Broll Pro Tour', ['broll-men', 'broll-women']],
      ['SA Grand Tour', ['grand-tour-men-35', 'grand-tour-men-40', 'grand-tour-men-45', 'grand-tour-men-50', 'grand-tour-men-55']],
    ]);
    await page.select('.ap-sapa-category select', 'broll-men');
    await wait(page, '.ap-sapa-current', 'Broll committee 11-17');
    await click(page, 'Review standings');
    await wait(page, '[aria-labelledby=sapa-review-edition]', 'Broll Pro Tour · Men');
    await click(page, 'Back to editing');
    await page.select('.ap-sapa-category select', 'grand-tour-men-45');
    await wait(page, '#sapa-current-editions', 'SA Grand Tour');
    assert.equal(await page.$eval('.ap-sapa-editions', node => node.clientWidth >= node.scrollWidth), true);
    assert.deepEqual(await calls(page, publishCall), []);
    assert.equal(await page.$('[aria-labelledby=sapa-review-edition]'), null);
    await fill(page, 'input[name=reference]', 'SA Grand Tour signed edition');
    await click(page, 'Review standings');
    await wait(page, '[aria-labelledby=sapa-review-edition]', 'SA Grand Tour · Men Over 45');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'sapa-review-edition');
    await click(page, 'Publish edition');
    await wait(page, '[role=status]', 'SA Grand Tour · Men Over 45');
    await wait(page, '.ap-sapa-current', 'SA Grand Tour signed edition');
    const reviews = await calls(page, reviewCall);
    assert.deepEqual(reviews.map(review => review.p_category), ['broll-men', 'grand-tour-men-45']);
    assert.deepEqual(await calls(page, publishCall), [{ ...reviews[1], p_review_key: 'grand-tour-men-45:0:SA Grand Tour signed edition' }]);
    await page.select('.ap-sapa-category select', 'men');
    await wait(page, '.ap-sapa-current', 'SAPA approval 11-17');
  }));

  await t.test('a different circuit revision or revoked access invalidates a reviewed publication', () => withPage('circuits', 1280, async page => {
    await prepare(page);
    await page.select('.ap-sapa-category select', 'broll-men');
    await fill(page, 'input[name=reference]', 'Broll final approval');
    await click(page, 'Review standings');
    await wait(page, '[aria-labelledby=sapa-review-edition]', 'Broll Pro Tour · Men');
    await page.evaluate(() => { window.stale = true; });
    await click(page, 'Publish edition');
    await wait(page, '[role=alert]', 'The edition changed after review.');
    await wait(page, '.ap-sapa-current', 'Broll committee 11-17');
    await click(page, 'Reload current editions');
    await wait(page, '.ap-sapa-current', 'Another approved edition');
    await click(page, 'Review standings');
    await wait(page, '[aria-labelledby=sapa-review-edition]', 'Broll Pro Tour · Men');
    await page.evaluate(() => { window.revoked = true; });
    await click(page, 'Publish edition');
    await wait(page, '[role=alert]', 'An active account is required.');
    assert.equal((await calls(page, publishCall)).length, 1);
  }));

  await t.test('long mobile reviews paginate and stale publication requires another review', () => withPage('admin', 320, async page => {
    await prepare(page);
    const largerSheet = csv + Array.from({ length: 28 }, (_, index) => `\n${index + 100},${index + 3},0`).join('');
    await fill(page, 'textarea', largerSheet);
    await click(page, 'Review standings');
    await wait(page, 'tbody', 'Molly Player');
    await wait(page, '.ap-sapa-pagination', '1–25 of 30 players');
    await click(page, 'Next');
    await wait(page, '.ap-sapa-pagination', '26–30 of 30 players');
    await fill(page, 'input[type=search]', 'Molly');
    await wait(page, '.ap-sapa-pagination', '1–1 of 1 players');
    assert.equal(await page.$eval('.ap-sapa-editions', node => node.clientWidth >= node.scrollWidth), true);
    await page.evaluate(() => { window.stale = true; });
    await click(page, 'Publish edition');
    await wait(page, '[role=alert]', 'Reload current editions');
    await wait(page, '.ap-sapa-current', 'SAPA approval 11-17');
    assert.equal(await page.$('textarea'), null);
    await click(page, 'Reload current editions');
    await wait(page, '.ap-sapa-current', 'Another approved edition');
    await page.waitForSelector('textarea');
    assert.equal((await calls(page, publishCall)).length, 1);
  }));

  await t.test('Federations-only accounts and older connections have no publication controls', async () => {
    await withPage('federation-only', 1280, async page => {
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Ranking editions')), false);
      assert.deepEqual(await calls(page, 'get_admin_native_sapa_main_status'), []);
    });
    await withPage('old-backend', 1280, async page => {
      await click(page, 'Ranking editions');
      await wait(page, '[role=alert]', 'publication is unavailable');
      assert.equal(await page.$('textarea'), null);
      assert.deepEqual(await calls(page, publishCall), []);
    });
    await withPage('partial-backend', 1280, async page => {
      await click(page, 'Ranking editions');
      await wait(page, '[role=alert]', 'Could not verify the ranking edition');
      assert.equal(await page.$('.ap-sapa-category select'), null);
      assert.deepEqual(await calls(page, reviewCall), []);
    });
  });
});
