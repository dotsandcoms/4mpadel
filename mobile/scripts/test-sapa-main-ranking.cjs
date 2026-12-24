const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function load(file, modules = {}) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require: name => name.includes('sapa-main-ranking') ? main : modules[name] || {}, Date, Intl, setTimeout, clearTimeout, AbortController });
  return mod.exports;
}
const main = load('src/lib/sapa-main-ranking.ts');
const row = (gender = 'men', extra = {}) => ({ org: 'SAPA ranking', ranking_id: 15809, age_group_id: gender === 'men' ? 82 : 83, ranking_type: gender === 'men' ? 3 : 4, age_group: `${gender === 'men' ? 'Men' : 'Women'}-Main`, match_type: `${gender === 'men' ? 'Men' : 'Women'}-Doubles`, rank: '6', points: '7672', ...extra });
const grand = row('men', { org: 'SA Grand Tour', ranking_id: 16482, rank: '1', points: '1000' });
const profile = { name: 'Aidan', category: 'Men', preferred_ranking: 'SA Grand Tour|Men-Main|Men-Doubles', active_ranking_label: 'SA Grand Tour - Men-Main', rank_label: '1', points: 1000, rankings: [grand, row()] };
test('SAPA rank and points come from one national row, never active Grand Tour fields', () => {
 const result = main.withSapaMainRanking(profile);
 assert.equal(result.points, 7672); assert.equal(result.rank_label, '6'); assert.equal(result.sapa_main_label, 'SAPA Men-Main');
 assert.equal(result.preferred_ranking, profile.preferred_ranking); assert.equal(profile.points, 1000);
});
test('female identity selects Women-Main even when a male row has more points', () => {
 for (const gender of ['Female', 'Women', 'female']) {
  const result = main.resolveSapaMainRanking({ gender, category: 'Men', rankings: [row('men', { rank: 822, points: 23667 }), row('women', { rank: 2, points: 10444 })] });
  assert.equal(result.label, 'SAPA Women-Main'); assert.equal(result.rank, 2); assert.equal(result.points, 10444);
 }
});
test('Profile uses SAPA positions only for the correct player and category', () => {
 const row = { playerId: '2483', rank: 187, points: 312, category: 'men', edition: '2026-12-20' };
 const receipt = { men: { edition: row.edition, row }, women: { edition: row.edition, row: { ...row, rank: 20 } } };
 assert.equal(main.publishedSapaMainPosition('2483', 'men', receipt).rank, 187);
 assert.equal(main.publishedSapaMainPosition('2483', 'men', { ...receipt, men: null }), undefined);
 assert.equal(main.publishedSapaMainPosition('2483', 'men', { ...receipt, men: { edition: row.edition, row: null } }), null);
 assert.equal(main.publishedSapaMainPosition('1', 'men', receipt), undefined);
 assert.equal(main.recalculatedSapaMainPosition('2483', 'men', row).points, 312);
 for (const change of [{ playerId: 2483 }, { playerId: '1' }, { category: 'women' }, { rank: 0 }, { rank: 1.5 },
  { points: -1 }, { points: '312' }, { edition: '2026-02-30' }]) {
  assert.equal(main.recalculatedSapaMainPosition('2483', 'men', { ...row, ...change }), undefined);
 }
});
test('an absent matching main row stays unknown rather than showing another circuit or gender', () => {
 for (const rankings of [[grand], [row('women')], [row('men', { age_group: 'Men Over 35', age_group_id: 2 })], []]) {
  const result = main.withSapaMainRanking({ gender: 'Male', rankings, points: 99999, rank_label: '1' });
  assert.equal(result.rank_label, null); assert.equal(result.points, null);
 }
});
test('unknown gender can use a single main category but cannot guess between two', () => {
 assert.equal(main.resolveSapaMainRanking({ rankings: [row('women')] }).gender, 'women');
 assert.equal(main.resolveSapaMainRanking({ rankings: [row('men'), row('women')] }), null);
});
test('provider identifiers cannot be relabelled as a SAPA Main doubles record', () => {
 for (const patch of [{ ranking_id: 16482 }, { age_group_id: 2 }, { ranking_type: 4 }, { age_group: 'Men Over 35' }, { match_type: 'Men-Singles' }, { match_type: 'Mixed-Doubles' }]) {
  assert.equal(main.resolveSapaMainRanking({ gender: 'Male', rankings: [row('men', patch)] }), null);
 }
});
test('legacy JSON, numeric strings and generic Doubles remain supported', () => {
 const result = main.resolveSapaMainRanking({ category: "Men's Open", rankings: JSON.stringify([row('men', { ranking_id: '15809', age_group_id: '82', match_type: 'Doubles' })]) });
 assert.equal(result.points, 7672); assert.equal(result.rank, 6);
 assert.equal(main.resolveSapaMainRanking({ category: 'Ladies', rankings: [{ org: 'SAPA ranking', age_group: 'Women-Main', points: 0 }] }).points, 0);
});
test('malformed, negative, missing and conflicting values are never invented', () => {
 for (const points of [null, '', 'bad', -3, Infinity]) assert.equal(main.resolveSapaMainRanking({ gender: 'Male', rankings: [row('men', { points })] }).points, null);
 for (const rankings of ['bad json', {}, null]) assert.equal(main.resolveSapaMainRanking({ rankings }), null);
 assert.equal(main.resolveSapaMainRanking({ rankings: [row(), row('men', { points: 1 })] }), null);
 assert.equal(main.resolveSapaMainRanking({ rankings: [row(), row()] }).points, 7672);
});
const resolver = load('src/lib/website/player-ranking-selection.js');
const teams = load('src/lib/event-teams.ts', { './website/player-ranking-selection': resolver });
const entries = [{ id: 'a', division_id: 'open', full_name: 'Paul', partner_name: 'Aidan', email_hash: 'p', partner_email_hash: 'a' }, { id: 'b', division_id: 'open', full_name: 'Aidan', partner_name: 'Paul', email_hash: 'a', partner_email_hash: 'p' }];
test('event player badges, team total and default ordering use SAPA Main', () => {
 const group = teams.buildEventTeams([{ id: 'open', name: 'Open' }], entries, [{ name: 'Paul', gender: 'Male', points: 1, rankings: [row('men', { points: 2712 })] }, profile])[0];
 assert.deepEqual(Array.from(group.teams[0].players, p => p.points), [2712, 7672]);
 assert.equal(group.teams[0].total, 10384); assert.equal(group.teams[0].seed, 1);
});
test('event teams refresh public players in batches and clear awards without borrowing a stored score', async () => {
 const division = [{id:'open',name:'Open'}];
 const list = [{id:'a', division_id:'open', full_name:'Zareef Minty', partner_name:'Partner'},
   {id:'b', division_id:'open', full_name:'Other'}, {id:'c', division_id:'open', full_name:'Withdrawn', status:'withdrawn'}];
 const profiles = [
   {id:55, name:'Zareef Minty', gender:'Male', rankings:[row('men',{points:12,rank:1045})]},
   {id:56, name:'Partner', gender:'Female', rankings:[row('women')]},
   {id:57, name:'Other', gender:'Male'}, {id:58, name:'Withdrawn', gender:'Male'},
 ];
 const calls = [];
 let published = [{playerId:'55',name:'Zareef Minty',points:512,rank:129}];
 const client = {rpc:async (name, {p_category, p_player_ids}) => {
   assert.equal(name, 'get_public_sapa_main_standings');
   calls.push([p_category,Array.from(p_player_ids)]);
   const rows = p_category === 'men' ? [...published, {playerId:'57',name:'Other',points:510,rank:130}]
     : [{playerId:'56',name:'Partner',points:0,rank:333}];
   return {data:{category:p_category,edition:'2026-12-21',publication:'calculated',rows}};
 }};
 const refresh = async () => teams.buildEventTeams(division,list,profiles,await teams.fetchEventStandings(client,list,profiles))[0].teams;
 const [first] = await refresh();
 assert.deepEqual(calls,[['men',['55','57']],['women',['56']]]);
 assert.equal(first.id,'a'); assert.equal(first.total,512);
 assert.deepEqual(Array.from(first.players,p=>p.points),[512,0]);
 published = [];
 const [other,changed] = await refresh();
 assert.equal(other.id,'b'); assert.equal(changed.players[0].points,null); assert.equal(changed.total,null);
 assert.equal(changed.seed,null);
 published = [{playerId:'58',name:'Withdrawn',points:900,rank:1}];
 await assert.rejects(refresh(),/unavailable/);
});

test('team totals stay unavailable when one profile is missing or ambiguous', () => {
 for (const profiles of [[profile], [profile, { ...profile }]]) {
  const team = teams.buildEventTeams([{ id: 'open', name: 'Open' }], entries, profiles)[0].teams[0];
  assert.equal(team.total, null); assert.equal(team.seed, null);
 }
});
test('explicit division seed order remains separate from visible national points', () => {
 const profiles = [{ name: 'Aidan', gender: 'Male', rankings: [row('men', { points: 8000 }), { ...grand, points: 100 }] }, { name: 'Paul', gender: 'Male', rankings: [row('men', { points: 2000 }), { ...grand, points: 1000 }] }];
 const group = teams.buildEventTeams([{ id: 'open', name: 'Open', seeding_ranking_source: 'organisation:SA Grand Tour' }], entries.map(e => ({ ...e, partner_name: null })), profiles)[0];
 assert.equal(group.teams[0].players[0].name, 'Paul'); assert.equal(group.teams[0].total, 2000);
 assert.equal(group.teams[1].players[0].name, 'Aidan'); assert.equal(group.teams[1].total, 8000);
});
test('Home projects the signed-in snapshot without extra ranking-provider requests', async () => {
 let selected;
 const query = { select(value) { selected = value; return this; }, ilike() { return this; }, maybeSingle: async () => ({ data: profile }) };
 const home = load('src/lib/home.ts', { '@/lib/supabase': { supabase: { from: () => query } } });
 const player = await home.fetchPlayer('player@example.com', true);
 assert.equal(player.points, 7672); assert.equal(player.rank_label, '6'); assert.match(selected, /rankings/); assert.match(selected, /gender/);
});
test('public profiles project main points while retaining labelled ranking breakdowns', async () => {
 const q = { select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: { ...profile, id: 42 } }) };
 const players = load('src/lib/players.ts', { '@/lib/supabase': { supabase: { from: () => q } } });
 const player = await players.fetchPublicPlayer('42');
 assert.equal(player.points, 7672); assert.equal(player.rankings[0].points, '1000'); assert.equal(players.sapaMainRanking(player).points, '7672');
});
test('registration uses the same main projection and does not render missing points as zero', () => {
 const code = fs.readFileSync('src/app/events/register.tsx', 'utf8');
 assert.match(code, /setProfile\(player \? withSapaMainRanking\(player\)/);
 assert.match(code, /points,rankings,gender,category/);
 assert.doesNotMatch(fs.readFileSync('src/lib/player-hub.ts', 'utf8'), /points: match\?\.points \?\? p\.points/);
});
