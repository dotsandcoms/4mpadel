import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('live shell shows role-specific notices, refreshes unread activity, and searches the player directory', { timeout: 30000 }, async t => {
  const shell = readFileSync('src/pages/AdminPreview.jsx', 'utf8');
  const hosted = readFileSync('src/HostedAdminReview.jsx', 'utf8');
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'fictional-inbox', setup(builder) {
      builder.onResolve({ filter: /supabaseClient/ }, () => ({ path: 'fixture', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const supabase = window.client;' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import React, { useEffect, useMemo, useRef, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter } from 'react-router-dom';
      import { AnimatePresence, motion as Motion } from 'framer-motion';
      import { ArrowRight, CalendarDays, Search, Users, Bell, Menu, PanelLeftOpen, PanelLeftClose, Command, RefreshCw, Plus } from 'lucide-react';
      import { useAdminFeedNotifications } from './src/hooks/useAdminFeedNotifications.admin.js';
      import { ReviewNotifications, CreateEventMenu } from './src/pages/admin-preview/ReviewNavigationDialogs.jsx';
      import { findDirectoryPlayers } from './src/pages/admin-preview/commandSearch.js';
      import { LEGACY_ADMIN_PATH } from './src/utils/adminRoutes.js';
      const rehearsal = false, supabase = window.client;
      const PreviewTag = () => null, ScopeSwitcher = () => null;
      ${hosted.slice(hosted.indexOf('function ReviewNotice'), hosted.indexOf('function StartReview'))}
      ${shell.slice(shell.indexOf('function CommandPalette'), shell.indexOf('const PageHeading'))}
      function Harness() {
        const [open, setOpen] = useState(null);
        const [admin, setAdmin] = useState(false);
        const inbox = useAdminFeedNotifications(admin ? 'fixture' : null, 1);
        const go = (page, params) => { window.destination = [page, params]; };
        const close = () => setOpen(null);
        return <MemoryRouter>
          <ReviewNotice superAdmin={admin} />
          <button id="role" onClick={() => setAdmin(!admin)}>Change role</button>
          <Topbar inbox={inbox} onNotifications={admin && (() => setOpen('inbox'))} onCreate={() => setOpen('create')} onCommand={() => setOpen('search')}/>
          {open === 'inbox' && <ReviewNotifications inbox={inbox} go={go} onClose={close}/>}
          {open === 'create' && <CreateEventMenu onSelect={close} onClose={close}/>}
          {open === 'search' && <CommandPalette open searchPlayers={admin} go={go} workspaces={[]} registrations={[]}
            events={Array.from({length:14},(_,i)=>({ id:i+1, event_name:'Cup '+(i+1) }))} onClose={close}/>}
        </MemoryRouter>;
      }
      createRoot(document.getElementById('app')).render(<Harness/>);
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 800 });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.setContent('<div id="app"></div>');
  await page.addStyleTag({ path: 'src/pages/admin-preview/ReviewNavigationDialogs.css' });
  await page.evaluate(() => {
    window.items = [
      { id: '1', page: 'calendar', source: '456', kind: 'event_approval', pending: true, detail: 'Test Cup', read: false, happened: '2026-12-15T10:00:00Z' },
      { id: '3', page: 'federations', kind: 'federation_approval', pending: true, detail: 'Older request', read: true, happened: '2026-12-13T10:00:00Z' },
    ];
    window.client = {
      rpc(name, args) {
        if (name !== 'admin_live_inbox') throw Error('Unexpected RPC');
        for (const item of window.items) if (args.p_read.includes(item.id)) item.read = true;
        return { abortSignal: () => ({ data: { counts: { calendar: 1 }, items: structuredClone(window.items) } }) };
      },
      from(table) {
        if (table !== 'players') throw Error('Unexpected table');
        return { select() { return this; }, order() { return this; }, limit() { return this; },
          ilike(field, pattern) { window.lookup = [field, pattern]; return this; },
          abortSignal() { return { data: [{ id: 27, name: 'Fictional Player', email: 'fixture@example.invalid' }] }; } };
      },
    };
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.waitForSelector('#role');
  assert.equal(await page.$('.hosted-review-notice'), null);
  assert.equal(await page.$('.ap-notification-count'), null);
  await page.click('#role');
  await page.waitForSelector('.hosted-review-notice a[href="/legacy-admin"]');
  await page.waitForFunction(() => document.querySelector('.ap-notification-count')?.textContent === '1');
  await page.evaluate(() => {
    window.items.push({ id: '2', kind: 'player', page: 'players', pending: false, detail: 'Test entry', read: false, happened: '2026-12-17T10:00:00Z' });
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForSelector('.ap-bell-new');
  assert.equal(await page.$eval('.ap-notification-count', el => el.textContent), '2');
  await page.click('button[aria-label^="Open notifications"]');
  await page.waitForSelector('.ap-inbox-row a[href*="reviewEvent=456"]');
  const rowDetails = (selector = '.ap-inbox') => page.$$eval(selector + ' .ap-inbox-detail', nodes => nodes.map(node => node.textContent));
  assert.deepEqual(await rowDetails(), ['Test entry', 'Test Cup', 'Older request']);
  assert.deepEqual(await page.$$eval('.ap-inbox-unread', nodes => nodes.map(node => node.textContent)), ['Unread', 'Unread']);
  await page.click('.ap-inbox-row:has(a) .ap-inbox-meta button');
  await page.waitForFunction(() => document.querySelector('.ap-notification-count')?.textContent === '1');
  assert.deepEqual(await rowDetails('section[aria-label="Unread"]'), ['Test entry']);
  assert.deepEqual(await rowDetails('section[aria-label="Needs attention"]'), ['Test Cup', 'Older request']);
  await page.click('.ap-inbox-tools button');
  await page.waitForSelector('.ap-notification-count', { hidden: true });
  assert.equal(await page.$('.ap-inbox-unread'), null);
  assert.deepEqual(await rowDetails(), ['Test Cup', 'Older request', 'Test entry']);
  await page.keyboard.press('Escape');
  await page.click('.ap-create');
  await page.waitForSelector('.ap-create-choices');
  assert.ok(await page.$eval('.ap-create-choices', el => parseFloat(getComputedStyle(el).paddingLeft) >= 16));
  await page.keyboard.press('Escape');
  await page.click('.ap-search-button');
  await page.type('#admin-command-search', 'fictional  player');
  await page.waitForFunction(() => document.querySelector('.ap-command-results')?.textContent.includes('Fictional Player'));
  assert.deepEqual(await page.evaluate(() => window.lookup), ['name', '%fictional%player%']);
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(() => window.destination), ['player', { registration: { player_id: 27 } }]);
  await page.click('#role');
  await page.click('.ap-search-button');
  await page.type('#admin-command-search', 'cup 14');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => window.destination[1].event.id), 14);
  assert.deepEqual(errors, []);
});
