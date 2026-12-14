import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixture = `
  import { createRoot } from 'react-dom/client';
  import PlayerModal from './src/components/PlayerModal.jsx';
  const player = {
    id: 41, name: 'Fixture directory player', rankedin_id: 'R000000041',
    image_url: 'https://rankedin.com/fixture-photo.png',
    rankings: [{ org: 'SAPA Main', ranking_participant_id: 40, rank: 4, points: 300, match_type: 'Doubles' }],
  };
  createRoot(document.getElementById('root')).render(<PlayerModal player={player} onClose={() => {}} />);
`;

const modules = {
  supabaseClient: `export const supabase = {
    async rpc(name, args) {
      window.savedReads.push([name,args]);
      if (name === 'get_public_player_upcoming_fixtures') {
        return { data: { playerId:'41', fixtures:[{ id:'fixture-4m-first',kind:'tournament',eventId:'612',
          eventName:'Fixture 4M live draw',startsAt:'2025-12-09T12:00:00Z',status:'live',
          teamOne:['Fixture directory player'],teamTwo:['Native fixture opponent'],playerTeam:1 }] } };
      }
      if (name === 'get_public_player_competition_results') {
        return { data: { playerId:'41', matches:[{ id:'00000004-0000-4000-8000-000000000001',eventId:'990',
          eventName:'Fixture 4M saved result',divisionName:'Open',roundLabel:'Final',playedAt:'2026-10-18T19:00:00+02:00',
          teamOne:['Fixture directory player'],teamTwo:['Result opponent'],playerTeam:1,winnerTeam:1,retired:false,
          sets:[[6,4]],resultSummary:null }] } };
      }
      return { data: null };
    },
  };`,
  useRankedin: `const calls = {
    getPlayerEventsAsync: async () => { window.providerReads.push('events'); return []; },
    getPlayerMatches: async (_id, past) => { window.providerReads.push(past ? 'past' : 'upcoming'); return []; },
  }; export const useRankedin = () => calls;`,
  rankedinResults: `export async function refreshResultRanking(row) {
    window.providerReads.push('rankings'); return row;
  }`,
};

async function bundle(settings) {
  const { outputFiles } = await build({
    stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() },
    bundle: true, write: false, outdir: 'fixture', jsx: 'automatic',
    define: { 'import.meta.env': JSON.stringify(settings) },
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl' },
    plugins: [{
      name: 'public-player-source-fixture',
      setup(builder) {
        builder.onResolve({ filter: /\/(?:supabaseClient|useRankedin|rankedinResults)(?:\.js)?$/ }, ({ path }) =>
          ({ path: path.split('/').at(-1).replace(/\.js$/, ''), namespace: 'fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: modules[path] }));
      },
    }],
  });
  return outputFiles.find(file => file.path.endsWith('.js')).text;
}

async function activateTab(page, label) {
  const control = await page.waitForFunction(label => [...document.querySelectorAll('button')]
    .find(button => !button.disabled && button.textContent.trim().startsWith(label)), { polling: 50 }, label);
  try {
    // This fixture checks source selection while the real modal is still animating.
    await control.evaluate(button => button.click());
  } finally {
    await control.dispose();
  }
  await page.waitForFunction(label => [...document.querySelectorAll('button')].some(button =>
    button.textContent.trim().startsWith(label) && button.classList.contains('bg-padel-green')), { polling: 50 }, label);
}

const waitForVisibleText = (page, expected) => page.waitForFunction(expected => [...document.querySelectorAll('div,p')]
  .some(node => node.childElementCount === 0 && node.getClientRects().length > 0 && node.textContent.includes(expected)),
{ polling: 50 }, expected);

test('public player event and ranking sources opt out independently', async t => {
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const cases = [
    [{ VITE_PUBLIC_RANKEDIN_EVENTS: 'false', VITE_PUBLIC_RANKEDIN_RANKINGS: 'false' }, false, false],
    [{ VITE_PUBLIC_RANKEDIN_EVENTS: 'false' }, false, true],
    [{ VITE_PUBLIC_RANKEDIN_RANKINGS: 'false' }, true, false],
    [{}, true, true],
  ];
  const scripts = await Promise.all(cases.map(([settings]) => bundle(settings)));

  for (const [index, [, events, rankings]] of cases.entries()) {
    await t.test('events ' + events + ', rankings ' + rankings, async () => {
      const page = await browser.newPage();
      const errors = [];
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => errors.push(error.message));
      await page.setRequestInterception(true);
      const providerRequests = [];
      page.on('request', request => {
        if (request.url().includes('rankedin.com')) providerRequests.push(request.url());
        void request.abort();
      });
      try {
        await page.setContent('<style>.hidden{display:none}</style><div id="root"></div>');
        await page.evaluate(() => { window.providerReads = []; window.savedReads = []; });
        await page.addScriptTag({ content: scripts[index] });
        await activateTab(page, 'Matches');
        await activateTab(page, 'Upcoming (1)');
        await waitForVisibleText(page, 'Fixture 4M live draw');
        await activateTab(page, 'Past (1)');
        await waitForVisibleText(page, 'Fixture 4M saved result');
        await activateTab(page, 'Rankings');
        await waitForVisibleText(page, 'SAPA Main');
        if (rankings) {
          await page.waitForFunction(() => window.providerReads.includes('rankings'), { polling: 50 });
        }
        const calls = await page.evaluate(() => ({ provider: window.providerReads, saved: window.savedReads }));
        assert.equal(calls.provider.includes('events'), events);
        assert.equal(calls.provider.includes('upcoming'), events);
        assert.equal(calls.provider.includes('past'), events);
        assert.equal(calls.provider.includes('rankings'), rankings);
        assert.ok(calls.saved.some(([name, args]) => name === 'get_public_player_upcoming_fixtures' && args.p_player_id === '41'));
        assert.equal(providerRequests.length > 0, events && rankings);
        assert.deepEqual(errors, []);
      } finally { await page.close(); }
    });
  }
});
