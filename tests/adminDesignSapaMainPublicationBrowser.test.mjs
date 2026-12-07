import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixtureUrl = 'http://sapa-publication.fixture.invalid/';
const playerId = '9007199254740993';
const csv = `playerId,rank,points\n"${playerId}",1,1284.75\n42,2,0`;
const divisionId = '11111111-1111-4111-8111-111111111111';
const breakdownCsv = `playerId,eventId,divisionId,points,position,counted\n${playerId},9007199254740997,${divisionId},100.25,1st,true\n42,100,archive:12,30,9th–16th,false`;
const breakdownRows = [
  { playerId, eventId: '9007199254740997', divisionId, points: 100.25, position: '1', counted: true },
  { playerId: '42', eventId: '100', divisionId: 'archive:12', points: 30, position: '9th–16th', counted: false },
];
const awardSources = Array.from({ length: 26 }, (_, index) => ({
  eventId: String(300 - index), eventName: index < 2 ? 'Cape Open' : `Tournament ${index}`,
  divisionId: `33333333-3333-4333-8333-${String(index + 1).padStart(12, '0')}`,
  divisionName: index === 1 ? 'Challenger' : 'Open', eventDate: '2026-11-12', awardCount: 3, nonpublicAwardCount: index === 0 ? 1 : 0,
}));
awardSources[0].eventId = awardSources[1].eventId = '9223372036854775807';
awardSources.push({ eventId: '9007199254740997', eventName: 'Growthpoint SA Nationals', divisionId: divisionId,
  divisionName: 'Open', eventDate: '2026-10-21', awardCount: 4, nonpublicAwardCount: 0 });
const buildToken = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const archivedSources = [
  { eventId:'9223372036854775806', divisionId:'archive:7817', eventName:'Archived Cape Open', divisionName:'Men Open', eventDate:'2026-11-02',
    source:'archive', awardCount:0, nonpublicAwardCount:0, unmatchedAwardCount:3, categoryUnverified:true },
  { eventId:'104', divisionId:'archive:7817', eventName:'Archived Nationals', divisionName:'Open doubles', eventDate:'2026-10-19',
    source:'archive', awardCount:2, nonpublicAwardCount:1, unmatchedAwardCount:0, categoryUnverified:false },
  { eventId:'105', divisionId:'archive:7817', eventName:'Archived Spring Open', divisionName:'Open doubles', eventDate:'2026-09-15',
    source:'archive', awardCount:1, nonpublicAwardCount:0, unmatchedAwardCount:1, categoryUnverified:false },
];
const exactIdentityEntry = '9223372036854775805';
const firstIdentitySourceKey = 'f'.repeat(64);
const secondIdentitySourceKey = 'e'.repeat(64);
const identityToken = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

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
  let lastReview, lastBreakdownReview, lastAwardReview, lastIdentityReview, breakdownChecks = 0;
  const awardSources = ${JSON.stringify(awardSources)};
  const archivedSources = ${JSON.stringify(archivedSources)};
  const identitySlots = archivedSources.slice(0,2).map((source,index)=>({eventId:source.eventId,divisionId:source.divisionId,
    entryId:'${exactIdentityEntry}',slot:1,position:index===0?'4th':'3rd',points:index===0?45:60,
    archivedName:index===0?'Grady Example':null,providerId:null,providerParticipantId:index===0?'9007199254740993':null,reason:'missing_provider_id',
    sourceKey:index===0?'${firstIdentitySourceKey}':'${secondIdentitySourceKey}',latestRevision:0,canRevoke:false,assignmentEffective:false,assignment:null}));
  const identityPlayers = [{playerId:'${playerId}',name:'Grady Example',providerId:'R000000001'},
    {playerId:'9223372036854775807',name:'Grady Example',providerId:null}];
  const breakdowns = {};
  const publishedBreakdownRows = {};
  const archivePlayers = Array.from({ length: 26 }, (_, index) => ({
    providerId: 'R' + String(index + 1).padStart(9, '0'), name: 'Archived Player ' + (index + 1), rank: index + 1,
    status: index === 0 ? 'verified' : index === 1 ? 'needs_evidence' : 'queued', resultCount: index === 0 ? 12 : null,
  }));
  const client = {
    auth: { getUser: async () => ({ data: { user: window.changedAwardActor ? { ...user, id:'another-operator' } : user } }) },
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
      if (name === 'review_admin_sapa_ranking_archive_coverage') {
        if (window.revoked) return { error: { code: '42501' } };
        if (args.p_category !== 'men') return { data: null };
        const verifiedAt = window.changedArchive ? '2026-11-19T09:00:00.000000Z' : '2026-11-18T09:00:00.000000Z';
        if (args.p_expected_verified_at && args.p_expected_verified_at !== verifiedAt) return { error: { code: '40001' } };
        const term = (args.p_search || '').toLowerCase();
        const rows = archivePlayers.filter(row => !term || row.providerId.toLowerCase() === term || row.name.toLowerCase().includes(term));
        return { data: { category: 'men', edition: '2026-11-17', verifiedAt, sourceCount: archivePlayers.length,
          page: args.p_page, total: rows.length, rows: rows.slice((args.p_page - 1) * 25, args.p_page * 25) } };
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
      if (name === 'list_admin_archived_sapa_award_identity_slots') {
        const slot = identitySlots.find(row => row.eventId === args.p_event_id && row.divisionId === args.p_division_id);
        if (!slot) throw new Error('The identity slot list escaped its exact archive source');
        return {data:{category:args.p_category,edition:args.p_edition,eventId:slot.eventId,divisionId:slot.divisionId,
          rows:[structuredClone(slot)],hasMore:false,nextOffset:null}};
      }
      if (name === 'search_admin_archived_sapa_identity_players') {
        return {data:{query:args.p_query,players:identityPlayers.filter(player => player.playerId === args.p_query
          || player.name.toLowerCase().includes(args.p_query.toLowerCase()))}};
      }
      if (['review_admin_archived_sapa_award_identity','confirm_admin_archived_sapa_award_identity'].includes(name)) {
        const slot = identitySlots.find(row => row.eventId === args.p_event && row.divisionId === 'archive:'+args.p_class
          && row.entryId === args.p_entry && row.slot === args.p_side);
        if (!slot || args.p_category !== 'men' || args.p_edition !== '2026-11-28') throw new Error('Award identity escaped the selected event, class, entry or side');
        const scope = {version:1,category:args.p_category,edition:args.p_edition,eventId:slot.eventId,divisionId:slot.divisionId,
          entryId:slot.entryId,side:slot.slot,sourceKey:slot.sourceKey};
        if (name === 'review_admin_archived_sapa_award_identity') {
          const assigning = args.p_action === 'assign';
          const player = assigning ? identityPlayers.find(row=>row.playerId===args.p_player_id) : slot.assignment;
          if (!args.p_reference || args.p_expected_source_key !== slot.sourceKey || args.p_expected_revision !== slot.latestRevision
              || assigning && (!player || slot.canRevoke) || !assigning && (args.p_action !== 'revoke' || !slot.canRevoke || args.p_player_id !== null)) {
            throw new Error('Award identity did not include exact evidence, revision and proof');
          }
          lastIdentityReview = {...scope,position:slot.position,points:slot.points,action:args.p_action,player:player?{playerId:player.playerId,name:player.name}:null,
            reference:args.p_reference,currentRevision:slot.latestRevision,reviewToken:'${identityToken}',expiresAt:'2026-11-28T20:00:00Z'};
          return {data:lastIdentityReview};
        }
        if (window.identityStale) return {error:{code:'40001',message:'The archived slot changed. Review the current source again.'}};
        if (args.p_review_token !== lastIdentityReview?.reviewToken || lastIdentityReview.eventId !== slot.eventId
            || lastIdentityReview.currentRevision !== slot.latestRevision) throw new Error('The archived identity review token did not match');
        const assigning = lastIdentityReview.action === 'assign';
        slot.latestRevision++;
        slot.canRevoke = assigning;
        slot.assignmentEffective = assigning;
        slot.assignment = assigning ? {...lastIdentityReview.player,decisionId:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',revision:slot.latestRevision} : null;
        const source = archivedSources.find(row => row.eventId === slot.eventId && row.divisionId === slot.divisionId);
        source.awardCount += assigning ? 1 : -1;
        source.unmatchedAwardCount += assigning ? -1 : 1;
        return {data:{...scope,action:lastIdentityReview.action,playerId:slot.assignment?.playerId ?? null,
          revision:slot.latestRevision,decidedAt:'2026-11-28T11:00:00Z',reviewToken:'${identityToken}'}};
      }
      if (['list_admin_native_sapa_award_divisions','list_admin_archived_sapa_award_divisions','review_admin_native_sapa_ranking_edition',
        'review_admin_native_sapa_mixed_ranking_edition','confirm_admin_native_sapa_ranking_edition'].includes(name)) {
        if (window.mode === 'awards-unsupported') return { error: { code: 'PGRST202' } };
        if (window.mode === 'archives-unsupported' && name === 'list_admin_archived_sapa_award_divisions') return { error: { code: 'PGRST202' } };
        if (!['men','women'].includes(args.p_category)) throw new Error('Wrong ranking category');
        const scope = { category: args.p_category, edition: args.p_edition };
        if (name === 'list_admin_native_sapa_award_divisions' || name === 'list_admin_archived_sapa_award_divisions') {
          const query = args.p_query?.toLowerCase() || '';
          const sources = name === 'list_admin_archived_sapa_award_divisions' ? archivedSources : awardSources;
          const filtered = sources.filter(row => row.eventDate >= args.p_from && row.eventDate <= args.p_through
            && (row.eventName.toLowerCase().includes(query) || row.divisionName.toLowerCase().includes(query)));
          const end = args.p_offset + args.p_limit;
          return { data: { ...scope, from: args.p_from, through: args.p_through, query: args.p_query,
            policy:'sapa_main_best_8_rolling_12_months', divisions: filtered.slice(args.p_offset, end),
            hasMore: end < filtered.length, nextOffset: end < filtered.length ? end : null } };
        }
        const current = editions[args.p_category];
        if (name === 'review_admin_native_sapa_ranking_edition' || name === 'review_admin_native_sapa_mixed_ranking_edition') {
          if (args.p_counted_limit !== 8) throw new Error('Best 8 must be fixed');
          const mixed = name === 'review_admin_native_sapa_mixed_ranking_edition';
          const divisions = awardSources.filter(row => args.p_division_ids.includes(row.divisionId));
          if (divisions.length !== args.p_division_ids.length) throw new Error('A foreign division escaped selection');
          const selectedArchives = mixed ? archivedSources.filter(source => args.p_archive_sources.some(row =>
            row.eventId === source.eventId && row.divisionId === source.divisionId)) : [];
          if (mixed && (args.p_confirm_archive_category !== true || selectedArchives.length !== args.p_archive_sources.length)) {
            throw new Error('An archived source escaped exact selection and category confirmation');
          }
          divisions.push(...selectedArchives);
          const standings = [{playerId:'${playerId}',name:'Grady Example',rank:1,points:180,change:current ? 2 : null},
            {playerId:'42',name:'Molly Player',rank:1,points:180,change:null}];
          const pick = ({eventId,divisionId,eventDate}) => ({eventId,divisionId,eventDate});
          const tieSources = mixed ? selectedArchives.filter(row => row.awardCount > 0) : divisions;
          const tieBreaks = tieSources.length > 1 && tieSources[0].eventId !== tieSources.at(-1).eventId
            ? [{playerId:'${playerId}',points:20,counted:pick(tieSources[0]),additional:pick(tieSources.at(-1))}] : [];
          const archiveFields = mixed ? { archiveSources:args.p_archive_sources, archivedDivisionCount:selectedArchives.length,
            unmatchedAwardCount:selectedArchives.reduce((total,row)=>total+row.unmatchedAwardCount,0) } : {};
          lastAwardReview = { ...scope, ...archiveFields, version:mixed?2:1, divisionIds:args.p_division_ids, divisions, reference:args.p_reference,
            countedLimit:8, baseRevision:current?.revision ?? 0, nextRevision:(current?.revision ?? 0) + 1,
            baseline:current ? { source:'fourm',edition:current.edition,playerCount:current.sourceCount,unmappedPlayerCount:0 }
              : {source:'archive',edition:'2026-11-03',playerCount:7,unmappedPlayerCount:2},
            standingCount:standings.length, resultCount:divisions.reduce((total,row)=>total+row.awardCount,0),
            addedPlayerCount:current ? 1 : null, removedPlayerCount:current ? 2 : 3, standings, tieBreaks,
            reviewToken:'${buildToken}',expiresAt:'2026-11-28T20:00:00Z' };
          return { data: window.archivedWrongTuple ? { ...lastAwardReview, archiveSources: lastAwardReview.archiveSources.map(row => ({ ...row, eventId:'404' })) } : lastAwardReview };
        }
        const reviewed = lastAwardReview;
        if (args.p_confirm_complete !== true || args.p_review_token !== reviewed?.reviewToken || reviewed.category !== scope.category || reviewed.edition !== scope.edition) {
          throw new Error('An award edition escaped deliberate confirmation');
        }
        if (window.staleAward) {
          editions[scope.category] = { ...current, edition:'2026-11-20', revision:current.revision + 1, reference:'Newer official edition' };
          return { error: { code:'40001',message:'The reviewed award edition changed.' } };
        }
        const { reference, standingCount, resultCount, nextRevision } = reviewed;
        const publishedAt = '2026-11-28T11:00:00Z';
        editions[scope.category] = { ...scope, revision:nextRevision, reference, sourceCount:standingCount, publishedAt };
        const archiveReceipt = reviewed.version === 2 ? {archivedDivisionCount:reviewed.archivedDivisionCount,
          unmatchedAwardCount:reviewed.unmatchedAwardCount} : {};
        return { data:{ ...scope, ...archiveReceipt, version:reviewed.version, editionRevision:nextRevision, breakdownRevision:1, reference,
          divisionCount:reviewed.divisions.length, standingCount,resultCount,publishedAt,reviewToken:reviewed.reviewToken } };
      }
      if (['get_admin_native_ranking_breakdown_status', 'review_native_ranking_breakdown_update', 'publish_native_ranking_breakdown_update'].includes(name)) {
        if (window.mode === 'breakdown-unsupported') return { error: { code: 'PGRST202' } };
        const edition = editions[args.p_category];
        if (args.p_edition_revision !== edition?.revision) return { error: { code: '40001', message: 'The ranking edition changed.' } };
        const key = edition.category + ':' + edition.revision;
        if (name === 'get_admin_native_ranking_breakdown_status') return { data: breakdowns[key] ?? null };
        const receipt = { version: 1, category: edition.category, edition: edition.edition, editionRevision: edition.revision,
          revision: (breakdowns[key]?.revision ?? 0) + 1, reference: args.p_reference, rowCount: args.p_rows.length,
          playerCount: new Set(args.p_rows.map(row => row.playerId)).size };
        const retained = (publishedBreakdownRows[key] ?? []).filter(row => !args.p_rows.some(change => change.playerId === row.playerId));
        const retainedPlayerCount = new Set(retained.map(row => row.playerId)).size;
        if (name === 'review_native_ranking_breakdown_update') {
          if (window.totalMismatch) return { error: { code: '22023', message: 'Counted points for player 42 do not match the ranking edition.' } };
          const reviewKey = (++breakdownChecks).toString(16).padStart(64, '0');
          window.latestBreakdownReviewKey = reviewKey;
          lastBreakdownReview = { args, reviewKey };
          return { data: { ...receipt, reviewKey, retainedPlayerCount, retainedRowCount: retained.length,
            rows: args.p_rows.map(row => ({ ...row, ...(window.malformedBreakdown ? { counted: !row.counted } : {}),
              playerName: names[row.playerId] || 'Synthetic player ' + row.playerId, rankingPoints: row.counted ? row.points : 0,
              eventName: row.divisionId.startsWith('archive:') ? 'Decade Cup' : 'National championship', divisionName: 'Open',
              eventDate: '2026-10-10', eventType: 'tournament', tier: null, source: row.divisionId.startsWith('archive:') ? 'archive' : 'native' })) } };
        }
        const equal = Object.entries(lastBreakdownReview.args).every(([argument, value]) => JSON.stringify(value) === JSON.stringify(args[argument]));
        if (!equal || lastBreakdownReview.reviewKey !== args.p_review_key) throw new Error('A different ranking breakdown escaped review');
        if (window.staleBreakdown) {
          editions[edition.category] = { ...edition, edition: '2026-11-19', revision: edition.revision + 1 };
          return { error: { code: '40001', message: 'The ranking edition changed after review.' } };
        }
        const published = { ...receipt, rowCount: receipt.rowCount + retained.length,
          playerCount: receipt.playerCount + retainedPlayerCount, publishedAt: '2026-11-28T11:00:00Z' };
        breakdowns[key] = published;
        publishedBreakdownRows[key] = [...retained, ...args.p_rows];
        return { data: published };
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
const breakdownStatus = 'get_admin_native_ranking_breakdown_status';
const breakdownReview = 'review_native_ranking_breakdown_update';
const breakdownPublish = 'publish_native_ranking_breakdown_update';
const awardList = 'list_admin_native_sapa_award_divisions';
const archivedAwardList = 'list_admin_archived_sapa_award_divisions';
const awardReview = 'review_admin_native_sapa_ranking_edition';
const mixedAwardReview = 'review_admin_native_sapa_mixed_ranking_edition';
const awardPublish = 'confirm_admin_native_sapa_ranking_edition';
const identityList = 'list_admin_archived_sapa_award_identity_slots';
const identitySearch = 'search_admin_archived_sapa_identity_players';
const identityReview = 'review_admin_archived_sapa_award_identity';
const identityConfirm = 'confirm_admin_archived_sapa_award_identity';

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

  await t.test('staff can inspect and search the exact imported archive without publishing an edition', () => withPage('admin', 320, async page => {
    const section = 'section[aria-labelledby="sapa-archive-coverage"]';
    const method = 'review_admin_sapa_ranking_archive_coverage';
    await click(page, 'Ranking editions');
    await click(page, 'Review archive coverage');
    await wait(page, `${section} tbody`, 'Needs evidence');
    await wait(page, `${section} [role=status]`, '1–25 of 26 players');
    assert.deepEqual(await page.$$eval(`${section} tbody tr:first-child td`, cells => cells.map(cell => cell.textContent)), ['1','12','Verified']);
    assert.equal(await page.$eval(`${section} h2`, heading => heading === document.activeElement), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

    await click(page, 'Next');
    await wait(page, `${section} tbody`, 'Archived Player 26');
    assert.deepEqual((await calls(page, method)).at(-1), {
      p_category: 'men', p_search: null, p_page: 2, p_expected_verified_at: '2026-11-18T09:00:00.000000Z',
    });
    await fill(page, `${section} input`, 'R000000002');
    await click(page, 'Search');
    await wait(page, `${section} [role=status]`, '1–1 of 1 player');
    assert.equal(await page.$eval(`${section} tbody th`, row => row.textContent), 'Archived Player 2R000000002');

    await page.evaluate(() => { window.changedArchive = true; });
    await click(page, 'Search');
    await wait(page, `${section} [role=alert]`, 'The imported edition changed.');
    await click(page, 'Reload archive coverage');
    await wait(page, `${section} tbody`, 'Needs evidence');
    await page.evaluate(() => { window.revoked = true; });
    await click(page, 'Reload archive coverage');
    await wait(page, `${section} [role=alert]`, 'Current platform administrator access is required.');
    await click(page, 'Back to ranking editions');
    await page.waitForFunction(() => document.activeElement?.textContent === 'Review archive coverage', { polling: 50 });
    assert.deepEqual(await calls(page, publishCall), []);
  }));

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

  await t.test('review and publish a complete points breakdown against the exact current edition at phone width', () => withPage('admin', 320, async page => {
    await click(page, 'Ranking editions');
    await click(page, 'Manage points breakdown');
    await wait(page, '.ap-sapa-breakdown', 'This edition has no published points breakdown.');
    assert.deepEqual(await calls(page, breakdownStatus), [{ p_category: 'men', p_edition_revision: 1 }]);
    assert.deepEqual(await calls(page, breakdownPublish), []);
    await fill(page, 'input[name=breakdownReference]', 'Federation results sheet 11-17');
    await fill(page, 'textarea', `${breakdownCsv}\n${breakdownCsv.split('\n')[1]}`);
    await click(page, 'Review points breakdown');
    await wait(page, '[role=alert]', 'Result row 3 repeats a result');
    assert.deepEqual(await calls(page, breakdownReview), []);

    await fill(page, 'textarea', breakdownCsv);
    await page.evaluate(() => { window.totalMismatch = true; });
    await click(page, 'Review points breakdown');
    await wait(page, '[role=alert]', 'Counted points for player 42 do not match');
    assert.equal(await page.$('.ap-sapa-breakdown-review'), null);
    await page.evaluate(() => { window.totalMismatch = false; window.malformedBreakdown = true; });
    await click(page, 'Review points breakdown');
    await wait(page, '[role=alert]', 'Could not verify the ranking breakdown');
    assert.equal(await page.$('.ap-sapa-breakdown-review'), null);
    await page.evaluate(() => { window.malformedBreakdown = false; });
    await click(page, 'Review points breakdown');
    await wait(page, '.ap-sapa-breakdown-review', '2 results · 2 players');
    await wait(page, 'tbody', 'National championship');
    await wait(page, 'tbody', '9th–16th');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Review points breakdown');
    assert.equal(await page.$eval('.ap-sapa-editions', node => node.clientWidth >= node.scrollWidth), true);
    assert.equal(await page.$eval('.ap-sapa-breakdown-table', node => node.scrollWidth > node.clientWidth), true);
    assert.deepEqual((await calls(page, breakdownReview)).at(-1), {
      p_category: 'men', p_edition_revision: 1, p_reference: 'Federation results sheet 11-17', p_rows: breakdownRows,
    });
    assert.deepEqual(await calls(page, breakdownPublish), []);
    await fill(page, 'input[type=search]', 'Decade');
    await wait(page, '.ap-sapa-pagination', '1–1 of 1 results');
    await click(page, 'Cancel review');
    assert.equal(await page.$('.ap-sapa-breakdown-review'), null);
    assert.equal(await page.$eval('textarea', input => input.value), breakdownCsv);
    await fill(page, 'input[name=breakdownReference]', 'Signed federation results sheet');
    await click(page, 'Review points breakdown');
    await wait(page, '.ap-sapa-breakdown-review', 'Signed federation results sheet');
    await click(page, 'Publish points breakdown');
    await wait(page, '[role=status]', 'Points breakdown published.');
    await wait(page, '.ap-sapa-reference', 'Last publication · 2 results for 2 players · Signed federation results sheet');
    await wait(page, '.ap-sapa-breakdown', '4M hides a player’s breakdown while linked competition evidence needs review.');
    assert.deepEqual(await calls(page, breakdownPublish), [{ ...(await calls(page, breakdownReview)).at(-1),
      p_review_key: await page.evaluate(() => window.latestBreakdownReviewKey) }]);
    await fill(page, 'input[name=breakdownReference]', 'One player correction');
    await fill(page, 'textarea', breakdownCsv.split('\n').slice(0, 2).join('\n').replace('1st,true', '2nd,true'));
    await click(page, 'Review points breakdown');
    await wait(page, '.ap-sapa-breakdown-review', 'One other player keeps their saved breakdown.');
    await wait(page, 'tbody', '2nd');
    await click(page, 'Publish points breakdown');
    await wait(page, '.ap-sapa-reference', 'Last publication · 2 results for 2 players · One player correction');
    assert.deepEqual((await calls(page, breakdownPublish)).at(-1).p_rows, [{ ...breakdownRows[0], position: '2nd' }]);
    assert.deepEqual(await calls(page, publishCall), []);
    await click(page, 'Back to ranking editions');
    await page.waitForFunction(() => document.activeElement.textContent.trim() === 'Manage points breakdown');
  }));

  await t.test('category switching, stale editions and revoked access require a new breakdown review', () => withPage('circuits', 1280, async page => {
    await click(page, 'Ranking editions');
    await page.waitForSelector('.ap-sapa-category select');
    await page.select('.ap-sapa-category select', 'women');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Manage points breakdown')), false);
    await page.select('.ap-sapa-category select', 'broll-men');
    await click(page, 'Manage points breakdown');
    await wait(page, '.ap-sapa-breakdown', 'Broll Pro Tour · Men');
    assert.deepEqual(await calls(page, breakdownStatus), [{ p_category: 'broll-men', p_edition_revision: 3 }]);
    const draft = async () => {
      await page.waitForSelector('textarea');
      await fill(page, 'input[name=breakdownReference]', 'Circuit approval sheet');
      await fill(page, 'textarea', breakdownCsv);
      await click(page, 'Review points breakdown');
      await wait(page, '.ap-sapa-breakdown-review', 'Circuit approval sheet');
    };
    await draft();
    await page.evaluate(() => { window.staleBreakdown = true; });
    await click(page, 'Publish points breakdown');
    await wait(page, '[role=alert]', 'The ranking edition changed after review.');
    assert.equal(await page.$('.ap-sapa-breakdown-review'), null);
    assert.equal(await page.$('textarea'), null);
    await click(page, 'Reload current editions');
    await wait(page, '.ap-sapa-current', '19 Nov 2026');
    await click(page, 'Manage points breakdown');
    await draft();
    assert.deepEqual((await calls(page, breakdownReview)).map(args => [args.p_category, args.p_edition_revision]), [['broll-men', 3], ['broll-men', 4]]);
    await page.evaluate(() => { window.revoked = true; });
    await click(page, 'Publish points breakdown');
    await wait(page, '[role=alert]', 'An active account is required.');
    assert.equal((await calls(page, breakdownPublish)).length, 1);
  }));

  await t.test('an older connection can still publish standings while the breakdown editor is unavailable', () => withPage('breakdown-unsupported', 390, async page => {
    await click(page, 'Ranking editions');
    await click(page, 'Manage points breakdown');
    await wait(page, '[role=alert]', 'Ranking breakdown publication is unavailable');
    assert.equal(await page.$('textarea'), null);
    assert.deepEqual(await calls(page, breakdownReview), []);
    assert.deepEqual(await calls(page, breakdownPublish), []);
    await click(page, 'Back to ranking editions');
    await page.waitForSelector('textarea');
  }));

  async function prepareAwardEdition(page, category) {
    await click(page, 'Ranking editions');
    if (category) {
      await page.waitForSelector('.ap-sapa-category select');
      await page.select('.ap-sapa-category select', category);
    }
    await click(page, 'Build from 4M awards');
    await fill(page, 'input[name=awardEditionDate]', '2026-11-28');
  }

  await t.test('Build from 4M awards keeps exact divisions across paging and search and explicitly publishes the reviewed SAPA edition', () => withPage('admin', 320, async page => {
    await prepareAwardEdition(page);
    await wait(page, '.ap-sapa-award-edition', 'best eight tournament results in a rolling 12-month period');
    await wait(page, '.ap-sapa-award-picker', 'Cape Open');
    await wait(page, '.ap-sapa-award-picker', '1 withheld for profile privacy');
    assert.equal(await page.$$eval('.ap-sapa-award-picker fieldset:first-child label', fields => fields.length), 2);
    await page.click('.ap-sapa-award-picker fieldset:first-child label:first-of-type input');
    await click(page, 'Next divisions');
    await wait(page, '.ap-sapa-pagination', 'Divisions 26–27');
    await fill(page, 'input[name=awardQuery]', 'Growthpoint');
    await fill(page, 'input[name=awardFrom]', '2026-10-01');
    await click(page, 'Filter divisions');
    await wait(page, '.ap-sapa-pagination', 'Divisions 1–1');
    await wait(page, '.ap-sapa-award-picker', 'Growthpoint SA Nationals');
    assert.deepEqual((await calls(page, awardList)).at(-1), { p_category:'men', p_edition:'2026-11-28', p_query:'Growthpoint',
      p_from:'2026-10-01', p_through:'2026-11-28', p_limit:25, p_offset:0 });
    await page.click('.ap-sapa-award-picker input');
    await wait(page, '.ap-sapa-award-sources summary', 'Selected divisions · 2');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Review award edition').disabled), true);
    await fill(page, 'input[name=awardEditionReference]', '2026 approval for native awards');
    await click(page, 'Review award edition');
    await wait(page, '.ap-sapa-award-edition h2', 'Review award edition');
    assert.deepEqual(await calls(page, awardReview), [{ p_category:'men', p_edition:'2026-11-28', p_division_ids:[awardSources[0].divisionId, divisionId],
      p_reference:'2026 approval for native awards', p_counted_limit:8 }]);
    assert.equal((await calls(page, awardPublish)).length, 0);
    await wait(page, '.ap-sapa-award-baseline', 'Current 4M edition · 17 Nov 2026 · 3 players');
    await wait(page, '.ap-sapa-award-baseline', '1 added · 2 removed');
    await wait(page, '.ap-sapa-award-sources summary', 'Equal points at the eighth-result cutoff · 1');
    await page.$eval('.ap-sapa-award-sources:nth-of-type(2) summary', node => node.click());
    await wait(page, '.ap-sapa-award-sources', 'Counted · Cape Open');
    assert.deepEqual(await page.$$eval('.ap-sapa-table tbody tr', rows => rows.map(row => row.firstElementChild.textContent)), ['1','1']);
    assert.equal(await page.$eval('.ap-sapa-editions', node => node.clientWidth >= node.scrollWidth), true);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Publish award edition').disabled), true);
    await page.click('.ap-sapa-confirm-edition input');
    await click(page, 'Publish award edition');
    await wait(page, '[role=status]', 'published with 2 players and 7 results from 2 divisions');
    assert.deepEqual(await calls(page, awardPublish), [{ p_category:'men', p_edition:'2026-11-28', p_review_token:buildToken, p_confirm_complete:true }]);
    assert.deepEqual(await calls(page, publishCall), []);
    await click(page, 'Back to ranking editions');
    await wait(page, '.ap-sapa-current', '2026 approval for native awards');
    await page.waitForSelector('textarea');
  }));

  await t.test('award review distinguishes a saved provider roster, and a changed actor must reopen', () => withPage('admin', 1280, async page => {
    await prepareAwardEdition(page, 'women');
    await wait(page, '.ap-sapa-award-picker', 'Cape Open');
    await page.click('.ap-sapa-award-picker fieldset:first-child label:first-of-type input');
    await fill(page, 'input[name=awardEditionReference]', 'Approved women’s awards');
    await click(page, 'Review award edition');
    await wait(page, '.ap-sapa-award-baseline', 'Last saved provider edition · 03 Nov 2026 · 7 players');
    await wait(page, '.ap-sapa-award-baseline', 'New player count unknown · 3 removed among matched players');
    await wait(page, '.ap-sapa-award-baseline', '2 previous provider rows had no exact 4M profile match');
    await wait(page, '.ap-sapa-table', 'Unknown');
    await page.click('.ap-sapa-confirm-edition input');
    await page.evaluate(() => { window.changedAwardActor = true; });
    await click(page, 'Publish award edition');
    await wait(page, '[role=alert]', 'signed-in account changed');
    assert.equal((await calls(page, awardPublish)).length, 0);
    assert.equal(await page.$('.ap-sapa-confirm-edition'), null);
  }));

  await t.test('a stale award edition reloads current standings and an unavailable picker leaves the CSV path available', async () => {
    await withPage('admin', 390, async page => {
      await prepareAwardEdition(page);
      await wait(page, '.ap-sapa-award-picker', 'Cape Open');
      await page.click('.ap-sapa-award-picker fieldset:first-child label:first-of-type input');
      await fill(page, 'input[name=awardEditionReference]', 'Approved award edition');
      await click(page, 'Review award edition');
      await page.waitForSelector('.ap-sapa-confirm-edition input');
      await page.click('.ap-sapa-confirm-edition input');
      await page.evaluate(() => { window.staleAward = true; });
      await click(page, 'Publish award edition');
      await wait(page, '[role=alert]', 'The reviewed award edition changed.');
      assert.equal(await page.$('.ap-sapa-confirm-edition'), null);
      await click(page, 'Reload current editions');
      await wait(page, '.ap-sapa-current', 'Newer official edition');
      assert.equal((await calls(page, awardPublish)).length, 1);
    });

    await withPage('awards-unsupported', 390, async page => {
      await prepareAwardEdition(page);
      await wait(page, '[role=alert]', 'Building from 4M awards is unavailable');
      await click(page, 'Back to ranking editions');
      await page.waitForSelector('textarea');
      assert.equal((await calls(page, awardReview)).length, 0);
      assert.equal((await calls(page, awardPublish)).length, 0);
    });

    await withPage('circuits', 390, async page => {
      await click(page, 'Ranking editions');
      await page.waitForSelector('.ap-sapa-category select');
      await page.select('.ap-sapa-category select', 'broll-men');
      await wait(page, '.ap-sapa-current', 'Broll committee');
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Build from 4M awards')), false);
    });
  });

  const selectHistoricalArchive = page => page.click('.ap-sapa-award-source label:nth-of-type(2) input');

  await t.test('an exact archived award can be assigned and revoked with two deliberate confirmations', () => withPage('admin', 320, async page => {
    const affectedSource = archivedSources[0];
    const exactPlayerId = '9223372036854775807';
    const scope = { p_category:'men', p_edition:'2026-11-28', p_event:affectedSource.eventId, p_class:'7817', p_entry:exactIdentityEntry, p_side:1 };
    await prepareAwardEdition(page);
    await selectHistoricalArchive(page);
    await wait(page, '.ap-sapa-award-picker', 'Archived Cape Open');
    await page.click('.ap-sapa-award-picker fieldset:nth-of-type(1) input');
    await page.click('.ap-sapa-award-picker fieldset:nth-of-type(2) input');
    const openIdentities = () => page.click('[aria-label="Review award identities for Archived Cape Open Men Open"]');
    await openIdentities();
    await wait(page, '.ap-sapa-identity-slots', 'RankedIn participant ID · 9007199254740993');
    assert.deepEqual(await calls(page, identityList), [{p_category:'men', p_edition:'2026-11-28',
      p_event_id:affectedSource.eventId, p_division_id:affectedSource.divisionId, p_limit:25, p_offset:0}]);
    assert.equal(await page.$eval('.ap-sapa-editions', node => node.clientWidth >= node.scrollWidth), true);
    const prepareAssignment = async () => {
      await click(page, 'Resolve award slot');
      await fill(page, 'input[name=archivePlayerQuery]', 'Grady Example');
      await click(page, 'Search approved players');
      await wait(page, '.ap-sapa-identity-players', exactPlayerId);
      await page.click('.ap-sapa-identity-players label:nth-of-type(2) input');
      await fill(page, 'input[name=awardIdentityProof]', 'Signed results sheet, entry 12');
      await click(page, 'Review assignment');
      await wait(page, '.ap-sapa-award-identity h2', 'Review award identity decision');
      await wait(page, '.ap-sapa-award-identity', `Grady Example · 4M ID ${exactPlayerId}`);
    };
    await prepareAssignment();
    assert.deepEqual(await calls(page, identitySearch), [{p_query:'Grady Example', p_limit:20}]);
    assert.deepEqual(await calls(page, identityReview), [{...scope, p_action:'assign', p_player_id:exactPlayerId,
      p_reference:'Signed results sheet, entry 12', p_expected_source_key:firstIdentitySourceKey, p_expected_revision:0}]);
    assert.deepEqual(await calls(page, identityConfirm), []);
    await page.evaluate(() => { window.identityStale = true; });
    await click(page, 'Confirm award identity');
    await wait(page, '[role=alert]', 'The archived slot changed');
    await wait(page, '.ap-sapa-identity-slots', exactIdentityEntry);
    await page.evaluate(() => { window.identityStale = false; });
    await prepareAssignment();
    await click(page, 'Confirm award identity');
    await wait(page, '[role=status]', 'Award identity saved.');
    await wait(page, '.ap-sapa-identity-slots', `Active assignment · Grady Example · 4M ID ${exactPlayerId}`);
    await click(page, 'Back to award sources');
    await wait(page, '.ap-sapa-award-picker', '2 award slots pending staff reconciliation');
    assert.deepEqual(await page.$$eval('.ap-sapa-award-picker input', nodes => nodes.map(node => node.checked)), [false, true, false]);

    await openIdentities();
    await wait(page, '.ap-sapa-identity-slots', 'Active assignment');
    await click(page, 'Revoke decision');
    await fill(page, 'input[name=awardIdentityProof]', 'Federation correction sheet');
    await click(page, 'Review revocation');
    await wait(page, '.ap-sapa-award-identity h2', 'Review award identity decision');
    assert.equal((await calls(page, identityConfirm)).length, 2);
    assert.deepEqual((await calls(page, identityReview)).at(-1), {...scope, p_action:'revoke', p_player_id:null,
      p_reference:'Federation correction sheet', p_expected_source_key:firstIdentitySourceKey, p_expected_revision:1});
    await click(page, 'Confirm revocation');
    await wait(page, '[role=status]', 'Award identity decision revoked.');
    await wait(page, '.ap-sapa-identity-slots', 'Resolve award slot');
    assert.deepEqual(await calls(page, identityConfirm), Array.from({length:3}, () => ({...scope, p_review_token:identityToken})));
    assert.deepEqual(await calls(page, awardPublish), []);
  }));

  await t.test('mixed awards bind each archived event and class, show coverage and require both deliberate confirmations', () => withPage('admin', 320, async page => {
    await prepareAwardEdition(page);
    await wait(page, '.ap-sapa-award-picker', 'Cape Open');
    await page.click('.ap-sapa-award-picker fieldset:first-child label:first-of-type input');
    await selectHistoricalArchive(page);
    await wait(page, '.ap-sapa-award-picker', 'Archived Cape Open');
    await wait(page, '.ap-sapa-award-picker', 'Category needs confirmation');
    await wait(page, '.ap-sapa-award-picker', '3 award slots pending staff reconciliation');
    assert.deepEqual(await calls(page, archivedAwardList), [{ p_category:'men', p_edition:'2026-11-28', p_query:null,
      p_from:'0001-01-01', p_through:'2026-11-28', p_limit:25, p_offset:0 }]);
    await fill(page, 'input[name=awardEditionReference]', 'Approved historical coverage');
    await page.click('.ap-sapa-award-picker fieldset:nth-of-type(1) input');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Review award edition').disabled), true);
    await page.click('.ap-sapa-confirm-edition input');
    await page.click('.ap-sapa-award-picker fieldset:nth-of-type(2) input');
    assert.equal(await page.$eval('.ap-sapa-confirm-edition input', input => input.checked), false);
    await page.click('.ap-sapa-award-picker fieldset:nth-of-type(3) input');
    await wait(page, '.ap-sapa-award-sources summary', 'Selected divisions · 4');
    await page.click('.ap-sapa-confirm-edition input');
    await click(page, 'Review award edition');
    await wait(page, '.ap-sapa-award-edition h2', 'Review award edition');
    assert.deepEqual(await calls(page, mixedAwardReview), [{ p_category:'men', p_edition:'2026-11-28', p_division_ids:[awardSources[0].divisionId],
      p_reference:'Approved historical coverage', p_counted_limit:8, p_archive_sources:archivedSources.map(({eventId,divisionId})=>({eventId,divisionId})),
      p_confirm_archive_category:true }]);
    assert.equal((await calls(page, awardReview)).length, 0);
    assert.equal((await calls(page, awardPublish)).length, 0);
    await wait(page, '.ap-sapa-award-edition', '1 4M divisions · 3 archived divisions. 4 award slots pending staff reconciliation');
    await wait(page, '.ap-sapa-award-sources', 'Archived Spring Open');
    await wait(page, '.ap-sapa-award-sources', '1 withheld for profile privacy');
    await wait(page, '.ap-sapa-award-sources', 'Counted · Archived Nationals');
    await wait(page, '.ap-sapa-award-sources', 'Additional result · Archived Spring Open');
    assert.equal(await page.$eval('.ap-sapa-editions', node => node.clientWidth >= node.scrollWidth), true);
    assert.equal(await page.$eval('.ap-sapa-confirm-edition input', input => input.checked), false);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Publish award edition').disabled), true);
    await page.click('.ap-sapa-confirm-edition input');
    await click(page, 'Publish award edition');
    await wait(page, '[role=status]', 'published with 2 players and 6 results from 4 divisions');
    await wait(page, '.ap-sapa-award-edition', 'Included 3 archived divisions. 4 award slots pending staff reconciliation');
    assert.deepEqual(await calls(page, awardPublish), [{p_category:'men',p_edition:'2026-11-28',p_review_token:buildToken,p_confirm_complete:true}]);
  }));

  await t.test('mixed award review blocks an all-unmatched draft and rejects a changed archive tuple', () => withPage('admin', 390, async page => {
    await prepareAwardEdition(page);
    await selectHistoricalArchive(page);
    await wait(page, '.ap-sapa-award-picker', 'Archived Cape Open');
    await page.click('.ap-sapa-award-picker fieldset:nth-of-type(1) input');
    await fill(page, 'input[name=awardEditionReference]', 'Approved archives');
    await page.click('.ap-sapa-confirm-edition input');
    await wait(page, '.ap-sapa-award-edition', 'Select a division with public player awards');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Review award edition').disabled), true);
    await page.click('.ap-sapa-award-picker fieldset:nth-of-type(2) input');
    await page.click('.ap-sapa-confirm-edition input');
    await page.evaluate(() => { window.archivedWrongTuple = true; });
    await click(page, 'Review award edition');
    await wait(page, '[role=alert]', 'selected award divisions changed');
    assert.equal((await calls(page, awardPublish)).length, 0);
  }));

  await t.test('an older connection keeps native award review available from the historical tab', () => withPage('archives-unsupported', 390, async page => {
    await prepareAwardEdition(page);
    await wait(page, '.ap-sapa-award-picker', 'Cape Open');
    await page.click('.ap-sapa-award-picker fieldset:first-child label:first-of-type input');
    await selectHistoricalArchive(page);
    await wait(page, '[role=alert]', 'Historical awards are unavailable');
    await fill(page, 'input[name=awardEditionReference]', 'Native awards still available');
    await click(page, 'Review award edition');
    await wait(page, '.ap-sapa-award-edition h2', 'Review award edition');
    assert.equal((await calls(page, mixedAwardReview)).length, 0);
    assert.equal((await calls(page, awardReview)).length, 1);
  }));
});
