import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const uuid = n => '70000000-0000-4000-8000-' + String(n).padStart(12, '0');
const organisationId = uuid(1), first = uuid(2), second = uuid(3);
const token = 'c'.repeat(64);
const fixture = {
  event: { id: 86, is_manual: true, event_name: 'Synthetic host tournament', organisation_id: organisationId },
  team: [
    { id: second, event_id: 86, full_name: 'Player Blue', division: 'Open', status: 'registered', payment_status: 'paid' },
    { id: first, event_id: 86, full_name: 'Player Amber', division: 'Open', status: 'registered', payment_status: 'pending' },
  ],
  organisationId, token,
};
const browserSource = `
  import React, { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import EventRemovalDialog, { HostEntryWithdrawalDialog } from './src/pages/admin-preview/EventRemovalDialog.jsx';
  const { event, team, organisationId, token } = window.fixture;
  const user = { id: 'fixture-owner' };
  let committed = false;
  const client = {
    auth: { async getUser() { return { data: { user: window.switchActor ? { id: 'foreign-user' } : user } }; } },
    async rpc(name, args) {
      window.calls.push([name, args]);
      const entries = args.p_entries.map(id => team.find(row => row.id === id))
        .map(row => ({ id: row.id, name: row.full_name, division: row.division, paymentStatus: row.payment_status }));
      return { data: { eventId: '86', organisationId, mode: args.p_mode, reviewToken: token,
        entries: window.crossReview ? [entries[0], entries[0]] : entries } };
    },
    functions: { async invoke(name, { body }) {
      window.calls.push([name, body]);
      if (window.stale) return { error: { context: new Response(JSON.stringify({ code: 'review_changed',
        error: 'The reviewed entries changed. Review the withdrawal again.' }), { status: 409 }) } };
      if (!committed) {
        committed = true;
        window.commits++;
        if (window.loseReceipt) throw Error('Lost acknowledgement');
      }
      const state = body.mode === 'refund' ? 'processing' : 'completed';
      return { data: { eventId: window.crossReceipt ? '87' : '86', organisationId, entries: body.registration_ids,
        state, totalRefunded: body.mode === 'cash_refund' ? 250 : 0, warnings: [] } };
    } },
  };
  function App() {
    const [open, setOpen] = useState(false);
    const onClose = receipt => { window.withdrawalCloseReceipts.push(receipt); setOpen(false); };
    return <><button type="button" onClick={() => setOpen(true)}>Open entry</button>
      {open && (window.platform
        ? <EventRemovalDialog event={event} team={team} onClose={onClose} save={async args => {
            window.platformSave.push(args);
            return { warnings: [] };
          }} />
        : <HostEntryWithdrawalDialog event={event} team={team} onClose={onClose}
            client={client} session={{ user }} scopeId={'org:' + organisationId} />)}
    </>;
  }
  createRoot(document.getElementById('root')).render(<App />);
`;

test('organiser withdrawal reviews each refund route and repeats only an ambiguous exact request', async t => {
  const bundle = await build({ stdin: { contents: browserSource, loader: 'jsx', resolveDir: process.cwd() },
    bundle: true, write: false, outfile: 'host-withdrawal.js', jsx: 'automatic',
    plugins: [{ name: 'local-fixture', setup(builder) {
      builder.onResolve({ filter: /\/supabaseClient(?:\.js)?$/ }, () => ({ path: 'offline', namespace: 'fixture' }));
      builder.onLoad({ filter: /./, namespace: 'fixture' }, () => ({ contents: 'export const supabase = {};' }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
  const dialog = 'dialog[open]';
  const waitText = (page, selector, text) => page.waitForFunction((sel, wanted) =>
    [...document.querySelectorAll(sel)].some(node => node.textContent.includes(wanted)), {}, selector, text);
  async function click(page, label, selector = 'dialog button') {
    const button = await page.waitForFunction((sel, wanted) => [...document.querySelectorAll(sel)].find(node =>
      !node.disabled && node.textContent.trim() === wanted), {}, selector, label);
    await button.asElement().click();
    await button.dispose();
  }
  async function visit(flags, exercise) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    try {
      await page.setViewport({ width: 390, height: 800 });
      await page.setRequestInterception(true);
      page.on('request', request => void request.abort());
      await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><main id="root"></main>');
      await page.evaluate((fixture, flags) => Object.assign(window, { fixture, ...flags, calls: [], commits: 0, withdrawalCloseReceipts: [], platformSave: [] }), fixture, flags);
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: js });
      await click(page, 'Open entry', 'button');
      await page.waitForSelector(dialog);
      await exercise(page);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }
  const review = async (page, mode) => {
    await page.select(dialog + ' select', mode);
    await click(page, 'Review withdrawal');
  };
  const reviewed = async (page, mode) => {
    await review(page, mode);
    await waitText(page, dialog + ' strong', 'Review withdrawal');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Review withdrawal');
    assert.deepEqual(await page.evaluate(() => window.calls), [['review_host_registration_withdrawal', {
      p_organisation: organisationId, p_event: '86', p_entries: [first, second], p_mode: mode,
    }]]);
    await waitText(page, dialog, 'Player Amber');
    await waitText(page, dialog, 'Player Blue');
  };

  await t.test('ordinary organiser options report withdrawal and the distinct refund outcome', async () => {
    for (const [mode, label, outcome] of [
      ['no_refund', 'Withdraw without a refund', 'Withdrawn without a refund'],
      ['cash_refund', 'Record an offline refund', 'Offline refund recorded'],
      ['refund', 'Request a Paystack refund', 'Refund status is processing'],
    ]) await visit({}, async page => {
      await reviewed(page, mode);
      await waitText(page, dialog, label);
      await click(page, 'Confirm withdrawal');
      await waitText(page, dialog, 'Team withdrawn');
      await waitText(page, dialog, outcome);
      assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), ['paystack-refund', {
        action: 'host_remove_reviewed', event_id: '86', organisation_id: organisationId,
        registration_ids: [first, second], mode, review_token: token,
      }]);
      await click(page, 'Done');
      assert.deepEqual(await page.evaluate(() => window.withdrawalCloseReceipts), [{ refresh: true }]);
    });
  });

  await t.test('lost acknowledgement reuses the original approved token without a second commit', () => visit({ loseReceipt: true }, async page => {
    await reviewed(page, 'refund');
    await click(page, 'Confirm withdrawal');
    await waitText(page, dialog + ' [role=alert]', 'could not confirm whether the withdrawal was saved');
    await click(page, 'Retry same withdrawal');
    await waitText(page, dialog, 'Refund status is processing');
    const { calls, commits } = await page.evaluate(() => ({ calls: window.calls, commits: window.commits }));
    assert.equal(commits, 1);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[1], calls[2]);
  }));

  await t.test('crossed review, changed actor, and stale confirmation leave unverified actions unavailable', async () => {
    await visit({ crossReview: true }, async page => {
      await review(page, 'refund');
      await waitText(page, dialog + ' [role=alert]', 'review did not match');
      assert.equal(await page.evaluate(() => window.calls.length), 1);
    });
    for (const [failure, reason, callCount] of [
      ['switchActor', 'signed-in account changed', 1],
      ['stale', 'reviewed entries changed', 2],
      ['crossReceipt', 'could not confirm whether the withdrawal was saved', 2],
    ]) await visit({}, async page => {
      await reviewed(page, 'refund');
      await page.evaluate(failure => { window[failure] = true; }, failure);
      await click(page, 'Confirm withdrawal');
      await waitText(page, dialog + ' [role=alert]', reason);
      assert.equal(await page.evaluate(() => window.calls.length), callCount);
      assert.equal(await page.$$eval(dialog + ' button', nodes => nodes.some(node => node.textContent === 'Retry same withdrawal')), failure === 'crossReceipt');
      assert.equal(await page.$$eval(dialog + ' [role=status]', nodes => nodes.some(node => node.textContent.includes('Team withdrawn'))), false);
    });
  });

  await t.test('platform removal keeps using its existing direct save contract', () => visit({ platform: true }, async page => {
    await page.select(dialog + ' select', 'cash_refund');
    await click(page, 'Confirm removal');
    await waitText(page, dialog, 'Removal request completed');
    assert.deepEqual(await page.evaluate(() => window.platformSave), [{ event: fixture.event, team: fixture.team, mode: 'cash_refund' }]);
    assert.deepEqual(await page.evaluate(() => window.calls), []);
  }));
});
