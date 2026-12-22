import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('profiles show only the current player’s signed points and Finance confirms only an outstanding manual repayment', async t => {
  const { outputFiles } = await build({
    bundle: true, write: false, outdir: 'dist', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    plugins: [{ name: 'offline', setup(builder) {
      builder.onResolve({ filter: /supabaseClient/ }, () => ({ path: 'client', namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const supabase = window.client;' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import { createRoot } from 'react-dom/client';
      import Points from './src/components/SapaEventPoints.jsx';
      import Manual from './src/pages/admin-preview/ManualCancellationRefunds.jsx';
      const root = createRoot(document.getElementById('app'));
      const entry = { id: 'entry', division: 'Mixed', full_name: 'Player A' };
      const manual = { id: 'cash', amount: 300, status: 'needs_attention', event_registration_id: 'entry',
        metadata: { method: 'cash', cover_type: 'entry', manual_cancellation: true } };
      const data = { event: { id: 517, event_name: 'Club Open' }, registrations: [entry], payments: [],
        refunds: [manual, { ...manual, id: 'online', metadata: { method: 'paystack' } }] };
      const session = { user: { id: 'admin' } };
      window.show = player => root.render(<><Points playerId={player} />
        <Manual data={data} session={session} client={window.client} refresh={() => { window.refreshed = true; }} /></>);
      window.show('7');
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setContent('<!doctype html><main id="app"></main>');
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith('.css')).text });
  await page.evaluate(() => {
    window.requests = [];
    window.client = {
      auth: { getUser: async () => ({ data: { user: { id: 'admin', email: 'staff@example.test' } } }) },
      rpc: async (name, args) => {
        if (name === 'sapa_profile_award_history') return { data: args.p_player_id === '7' ? [
          { eventId: '4', eventName: 'SAPA Open', divisionId: 'open', division: 'Open', position: '1st', date: '2026-12-14', points: 900, rankingScope: 'sapa-main' },
          { eventId: '5', eventName: 'Masters', divisionId: 'mens-40', division: 'Men’s 40+', position: '1st', date: '2026-12-14', points: 1000, rankingScope: 'mens-40-plus' },
        ] : [] };
        if (['account_is_active', 'is_super_admin'].includes(name)) return { data: true };
        window.requests.push([name, args]);
        return { data: { refund_id: 'cash', status: 'processed' } };
      },
    };
  });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith('.js')).text });
  await page.waitForFunction(() => document.body.innerText.includes('900 pts'));
  assert.match(await page.$eval('body', node => node.innerText), /Open · 1st · 2026-12-14/);
  assert.match(await page.$eval('body', node => node.innerText), /Men’s 40\+ · 1st · 2026-12-14/);
  await page.evaluate(() => window.show('8'));
  await page.waitForFunction(() => !document.body.innerText.includes('900 pts'));
  assert.equal((await page.$$('.ap-section-heading button')).length, 1);
  await page.click('.ap-section-heading button');
  await page.waitForSelector('dialog[open]');
  assert.equal(await page.$eval('dialog .ap-primary', el => el.disabled), true);
  await page.type('dialog input', 'Receipt 100');
  await page.click('dialog .ap-primary');
  await page.waitForSelector('dialog [role=status]');
  assert.deepEqual(await page.evaluate(() => window.requests), [['confirm_manual_cancellation_refund',
    { p_event_id: 517, p_refund_id: 'cash', p_amount: 300, p_reference: 'Receipt 100' }]]);
  await page.click('dialog .ap-secondary');
  await page.waitForFunction(() => window.refreshed);
});
