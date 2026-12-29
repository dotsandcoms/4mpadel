import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';
import { reviewPages } from '../src/pages/admin-preview/access.js';
import { pageGuide, recordGuide } from '../src/pages/admin-preview/adminTourSections.js';
import { WORKSPACES } from '../src/pages/admin-preview/tournament/utils/tournament/permissions.js';
import { workspaceGuide } from '../src/pages/admin-preview/adminTourSteps.js';

test('each Admin section has guidance', () => {
  assert.deepEqual(Object.keys(workspaceGuide).sort(), [...reviewPages].sort());
  for (const page of [...reviewPages, 'event', 'payment', 'rehearsal']) {
    assert.ok(Object.values(pageGuide[page]).flat().length >= 2, page);
  }
  for (const [name, groups] of Object.entries({ ...pageGuide, ...recordGuide })) {
    const selectors = new Set();
    for (const [selector, title, text] of Object.values(groups).flat()) {
      assert.ok(title && text && selector, name);
      assert.ok(!selectors.has(selector), name + ' repeats ' + selector);
      selectors.add(selector);
    }
  }
  for (const [id] of WORKSPACES) {
    assert.ok(pageGuide.tournaments['Tournament tabs'].some(([selector]) =>
      selector.endsWith('[data-tour-tab="' + id + '"]')), id);
  }
});

test('Admin tour follows the real navigation, supports narrow screens and remembers each user separately', { timeout: 45000 }, async t => {
  const shell = readFileSync('src/pages/AdminPreview.jsx', 'utf8');
  const extract = (start, end) => shell.slice(shell.indexOf(start), shell.indexOf(end, shell.indexOf(start)));
  const { outputFiles } = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { loader: 'jsx', resolveDir: process.cwd(), contents: `
      import React, { useId, useState, useRef, useEffect } from 'react';
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter, useNavigate } from 'react-router-dom';
      import { AnimatePresence, LayoutGroup, motion as Motion } from 'framer-motion';
      import { Zap, LayoutDashboard, Trophy, FileText, CalendarDays, MessageSquare, Bell, Network, Building2, MapPin, Users, UserPlus,
        WalletCards, CreditCard, ShieldCheck, Banknote, FileSpreadsheet, GalleryVerticalEnd, Mail, Settings2, Link2, Clock3, KeyRound,
        X, Menu, PanelLeftOpen, PanelLeftClose, ChevronDown, Check, Search, Command, RefreshCw, Plus, LockKeyhole, LogOut } from 'lucide-react';
      import { useAdminMobile } from './src/pages/admin-preview/useAdminMobile.js';
      import AdminTour, { RecordTour } from './src/pages/admin-preview/AdminTour.jsx';
      const useVisibleRefresh = () => [0];
      ${extract('const WORKSPACES =', 'const formatMoney')}
      ${extract('function PreviewTag', 'function LoginGate')}
      ${extract('function Sidebar', 'function CommandPalette')}
      ${extract('function Topbar', 'const PageHeading')}
      const app = createRoot(document.getElementById('app'));
      window.renderUser = (id, admin, autoStart = true) => {
        const operate = WORKSPACES.find(group => group.id === 'operate');
        const workspaces = admin ? WORKSPACES : [{ ...operate, items: operate.items.filter(item => item.page === 'events') }];
        const navToggle = <NavigationToggle collapsed={admin} />;
        app.render(<MemoryRouter><div className="ap-root" data-collapsed={admin || undefined}>
          <Sidebar navToggle={!admin && navToggle} workspaces={workspaces} page="events" activeWorkspace="operate" />
          <div className="ap-app">
            <Topbar navToggle={admin && navToggle} scope={{label:'Test club'}} scopes={[]} onNotifications={() => window.clicked++}
              inbox={{ unread: 2 }} onCreate={admin ? () => window.clicked++ : null}
              tour={<AdminTour key={id} page="events" scopeCount={1} userId={id} autoStart={autoStart} workspaces={workspaces} superAdmin={admin} />} />
            <main id="admin-preview-content" className="ap-main">
              <h1>Event manager</h1><section className="em-directory ap-section">
                <label className="em-bronze-filter" style={{ display:'block', marginTop:600 }}>
                  <input type="checkbox" onChange={() => window.clicked++} /> Show Bronze events
                </label>
              </section>
            </main>
          </div>
        </div></MemoryRouter>);
      };
      window.actions = 0;
      function Record() {
        const [tab, setTab] = useState('Profile');
        const ref = useRef(null);
        useEffect(() => { ref.current.showModal(); }, []);
        return <dialog ref={ref} className="test-record" style={{width:240}}>
          <RecordTour name="Player profile" />
          <nav aria-label="Player record sections" style={{display:'flex', overflowX:'auto', width:210}}>
            {['Profile', 'Events & teams', 'Manage'].map(item => <button key={item} type="button" data-tour-tab={item}
              style={{flex:'none', width:150, height:48}} aria-current={tab === item ? 'page' : undefined}
              onClick={() => { window.actions++; setTab(item); }}>{item}</button>)}
          </nav>
          <div className="pp-drawer-body">{tab === 'Profile' && <div className="pp-facts">Private player name</div>}
            {tab === 'Manage' && <div className="pp-manage-grid"><button onClick={() => window.clicked++}>Delete player</button></div>}
          </div>
        </dialog>;
      }
      window.showRecord = () => app.render(<div className="ap-root"><button className="ap-tour-launch">Admin tour</button><Record /></div>);
      window.clicked = 0;
      window.renderUser('first', true);
    ` },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewport({ width: 1440, height: 900 });
  await page.setRequestInterception(true);
  page.on('request', request => request.respond({ contentType:'text/html', body:'<!DOCTYPE html><style>body{margin:0}</style><div id="app"></div>' }));
  const load = async () => {
    await page.goto('https://test.invalid/');
    for (const path of ['src/styles/admin-court-control.css', 'src/pages/AdminPreview.css', 'src/pages/admin-preview/AdminTour.css', 'src/pages/admin-preview/AdminMobile.css']) {
      await page.addStyleTag({ content: readFileSync(path, 'utf8').replace(/^@import.*$/gm, '') });
    }
    // A previous decision about the old workspace tour isn't a visit to every module.
    await page.evaluate(() => localStorage.setItem('4m-admin-tour:v1:first', 'skipped'));
    await page.addScriptTag({ content: outputFiles[0].text });
    await page.waitForSelector('.ap-tour-launch');
  };
  await load();
  const open = '.ap-tour[open]';
  const wait = text => page.waitForFunction(value => document.querySelector('.ap-tour h2')?.innerText === value, { timeout: 4000 }, text);
  const labels = () => page.$$eval('.ap-tour-jump option', nodes => nodes.map(node => node.innerText));
  const jump = async text => {
    const i = (await labels()).indexOf(text);
    assert.ok(i > 0, text);
    await page.select('.ap-tour-jump', String(i - 1));
    await wait(text);
  };
  const fits = async () => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await page.evaluate(() => {
      const box = document.querySelector('.ap-tour-card');
      const a = box.getBoundingClientRect();
      const b = document.querySelector('.ap-tour-ring').getBoundingClientRect();
      return [a.left >= 0 && a.top >= 0 && a.right <= innerWidth && a.bottom <= innerHeight,
        box.scrollWidth <= box.clientWidth, b.width > 0 && b.height > 0, a.top >= b.bottom || b.top >= a.bottom || a.left >= b.right || b.left >= a.right];
    }), [true, true, true, true]);
  };
  await wait('Event manager');
  assert.deepEqual(await labels(), ['Jump to a section or step…', 'Find events', 'Show Bronze events']);
  assert.match(await page.$eval('.ap-tour-description', node => node.innerText), /compass.*This page/);
  await page.click('.ap-tour-skip');
  await page.waitForSelector(open, { hidden: true });
  // Start the tour with both the sidebar and Network collapsed.
  const network = '.ap-workspace-heading[aria-label="Network"]';
  await page.$eval(network, button => button.click());
  await page.click('.ap-tour-launch');
  await wait('Welcome to Admin');
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains('ap-tour-next')), true);
  assert.ok((await labels()).includes('Create an event'));
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains('ap-tour-skip')), true);
  await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  await page.keyboard.press('Enter');
  await wait('Navigation');
  await page.keyboard.press('ArrowRight');
  await wait('Working in');
  await fits();
  await page.keyboard.press('ArrowRight');
  await wait('Find a workspace');
  await page.keyboard.press('ArrowLeft');
  await wait('Working in');
  await jump('Players');
  await fits();
  await page.waitForSelector('[data-tour-page="players"]', { visible: true });
  await page.setViewport({ width: 390, height: 800 });
  await jump('Account security');
  await fits();
  await page.setViewport({ width: 320, height: 568 });
  await jump('Event manager');
  await fits();
  await page.keyboard.press('Escape');
  await page.waitForSelector(open, { hidden: true });
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains('ap-tour-launch')), true);
  assert.equal(await page.evaluate(() => document.querySelector('.ap-root').hasAttribute('data-tour-nav')), false);
  assert.equal(await page.$eval(network, button => button.ariaExpanded), 'false');
  await page.evaluate(() => window.renderUser('second', false));
  await wait('Event manager');
  assert.ok(await page.$eval('.ap-tour-next', node => node.getBoundingClientRect().bottom <= innerHeight - 12));
  await page.select('.ap-tour-jump', 'section:Find events');
  await wait('Show Bronze events');
  await page.click('.ap-tour .ap-secondary');
  await wait('Event manager');
  await page.click('.ap-tour-next');
  await wait('Show Bronze events');
  await fits();
  await page.click('.ap-tour-next');
  await page.waitForSelector(open, { hidden: true });
  await page.click('.ap-tour-launch');
  await wait('Welcome to Admin');
  const limited = await labels();
  assert.ok(limited.includes('Help shortcut') && limited.includes('Event manager'));
  assert.ok(!limited.includes('Players') && !limited.includes('Create an event') && !limited.includes('Notifications'));
  await page.evaluate(() => {
    const late = document.createElement('div');
    late.className = 'em-status-filter';
    late.innerText = 'Event status';
    document.querySelector('main').prepend(late);
  });
  await page.waitForFunction(() => document.querySelector('.ap-tour-jump').innerText.includes('Check past events'));
  await page.evaluate(() => document.querySelector('.em-status-filter').remove());
  await page.waitForFunction(() => !document.querySelector('.ap-tour-jump').innerText.includes('Check past events'));
  await page.click('.ap-tour-controls .ap-secondary');
  await wait('Show Bronze events');
  await fits();
  await page.click('.ap-tour-next');
  await page.waitForSelector(open, { hidden: true });
  assert.deepEqual(await page.evaluate(() => [window.clicked, window.scrollY, localStorage.getItem('4m-admin-tour:v2:first:events'),
    localStorage.getItem('4m-admin-tour:v2:second:events')]), [0, 0, 'skipped', 'finished']);
  await load();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.$(open), null);
  await page.click('.ap-tour-launch');
  await wait('Welcome to Admin');
  await jump('Replay the tour');
  await page.click('.ap-tour-next');
  await page.waitForSelector(open, { hidden: true });
  await page.evaluate(() => window.showRecord());
  await page.waitForSelector('.ap-tour-record', { visible: true });
  await page.click('.ap-tour-record');
  await wait('Profile');
  assert.deepEqual(await labels(), ['Tour overview', 'Profile', 'Events & teams', 'Manage', 'Confirm identity']);
  await jump('Manage');
  await fits();
  assert.equal(await page.evaluate(() => window.actions), 0);
  await page.click('.ap-tour-explore');
  await page.waitForFunction(() => document.querySelector('.ap-tour-jump').innerText.includes('Account actions'));
  assert.deepEqual(await labels(), ['Tour overview', 'Manage', 'Account actions']);
  await page.click('.ap-tour-next');
  await wait('Account actions');
  await page.keyboard.press('Escape');
  await page.waitForSelector(open, { hidden: true });
  assert.deepEqual(await page.evaluate(() => [
    document.querySelector('.test-record').open, document.activeElement.classList.contains('ap-tour-record'),
    document.querySelector('.test-record nav').scrollLeft, window.actions, window.clicked,
  ]), [true, true, 0, 1, 0]);
  assert.deepEqual(errors, []);
});
