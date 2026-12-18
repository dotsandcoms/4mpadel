const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{create,act}=require('react-test-renderer');global.IS_REACT_ACT_ENVIRONMENT=true;
const native=Object.fromEntries(['Pressable','ScrollView','Text','View','ActivityIndicator'].map(n=>[n,n]));native.StyleSheet={create:x=>x};native.useWindowDimensions=()=>({width:390,height:844,fontScale:1});native.AppState={addEventListener:()=>({remove(){}})};
function load(file,deps={}){const m={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{module:m,exports:m.exports,require:id=>id==='react'?React:id==='react/jsx-runtime'?require(id):id==='react-native'?native:deps[id]||{},console,Map,Set,Date,Intl});return m.exports;}
const data=load('src/lib/tournament-draw.ts'),fixture=require('./fixtures/tournament-draw.json'),sections=data.rankedinDrawSections(fixture.draw),theme={'@/theme/tokens':{lightBrand:{}},'@expo/vector-icons':{Ionicons:'Icon'},'expo-image':{Image:'Image'}};
const bracket=load('src/components/events/tournament-bracket.tsx',theme);
const board=load('src/components/events/tournament-draw.tsx',{...theme,'./tournament-bracket':bracket,'@/lib/tournament-draw':data,'expo-router':{useRouter:()=>({push(){}})},'@/lib/player-hub':{localPlayerCountryFlag:()=>''},'expo-image':{Image:'Image'}});
function text(node){return typeof node==='string'?node:node?.children?.map(text).join('')||'';}
test('published bracket shows every round and pending match; selecting a card preserves its round and identity',async()=>{let chosen,r;try{await act(async()=>{r=create(React.createElement(bracket.TournamentBracket,{section:sections[0],onMatch:(match,round)=>{chosen={match,round};}}));});const cards=r.root.findAllByType('Pressable');assert.equal(cards.length,sections[0].rounds.reduce((n,round)=>n+round.matches.length,0));const final=sections[0].rounds.at(-1);cards.at(-1).props.onPress();assert.equal(chosen.match.id,final.matches.at(-1).id);assert.equal(chosen.round.id,final.id);}finally{if(r)await act(async()=>r.unmount());}});
test('Draws switches between list and bracket; tapping the final returns to full match details',async()=>{let r;try{await act(async()=>{r=create(React.createElement(board.TournamentDrawBoard,{sections}));});const bracketButton=()=>r.root.findAllByType('Pressable').find(n=>text(n)==='Bracket view');assert(bracketButton());await act(async()=>bracketButton().props.onPress());let cards=r.root.findAllByType('Pressable').filter(n=>n.props.accessibilityLabel?.includes('View full match details'));assert.equal(cards.length,7);await act(async()=>cards.at(-1).props.onPress());assert(r.root.findAllByType('Pressable').find(n=>text(n)==='List view').props.accessibilityState.selected);const final=sections[0].rounds.at(-1).matches.at(-1);assert(r.root.findAllByType(board.TournamentDrawMatch).some(n=>n.props.match.id===final.id&&n.props.highlighted));}finally{if(r)await act(async()=>r.unmount());}});
test('group tables and Results do not offer a misleading knockout bracket',async()=>{let r;try{await act(async()=>{r=create(React.createElement(board.TournamentDrawBoard,{sections:[{id:'pool',name:'Pool A',kind:'group',rounds:[],standings:[]}]}));});assert(!r.root.findAllByType('Pressable').some(n=>text(n)==='Bracket view'));await act(async()=>r.update(React.createElement(board.TournamentDrawBoard,{sections,results:true})));assert(!r.root.findAllByType('Pressable').some(n=>text(n)==='Bracket view'));}finally{if(r)await act(async()=>r.unmount());}});
test('Results opens with the championship final and works backwards without changing the bracket',async()=>{let r;const before=JSON.stringify(sections);const completed=sections.map(section=>({...section,rounds:section.rounds.map(round=>({...round,matches:round.matches.map(match=>({...match,completed:true}))}))}));try{await act(async()=>{r=create(React.createElement(board.TournamentDrawBoard,{sections:completed,results:true}));});const cards=r.root.findAllByType(board.TournamentDrawMatch);assert.equal(cards[0].props.roundLabel,'Final');const chips=r.root.findAllByType('Pressable').map(text);assert(chips.indexOf('Final')<chips.indexOf('Semifinals'));assert(chips.indexOf('Semifinals')<chips.indexOf('Quarterfinals'));assert.equal(JSON.stringify(sections),before);const current=data.orderedResultRounds([{id:'third',name:'3rd place playoff',matches:[{round:3}]},{id:'final',name:'Final',matches:[{round:3}]},{id:'semi',name:'Semifinals',matches:[{round:2}]}]);assert.deepEqual(Array.from(current,r=>r.name),['Final','3rd place playoff','Semifinals']);}finally{if(r)await act(async()=>r.unmount());}});

test('bracket team labels stay one line and profile photos have an initials fallback',async()=>{let r;const match={...sections[0].rounds[0].matches[0],one:{players:[{id:'1',name:'A very long player name',photo:'https://example.test/photo.jpg'},{id:'2',name:'Another long player name',photo:null}],seed:null,placeholder:null}};try{await act(async()=>{r=create(React.createElement(bracket.TournamentBracket,{section:{...sections[0],rounds:[{...sections[0].rounds[0],matches:[match]}]},onMatch(){}}));});assert(r.root.findAllByType('Image').length);const labels=r.root.findAllByType('Text').filter(n=>n.props.ellipsizeMode==='tail');assert.equal(labels.length,2);assert(labels.every(n=>n.props.numberOfLines===1));assert(r.root.findAllByType('Text').some(n=>text(n)==='AL'));const label=r.root.findByType('Pressable').props.accessibilityLabel;assert(label.includes('A very long player name'));assert(label.includes('Another long player name'));}finally{if(r)await act(async()=>r.unmount());}});

test('Standings follows the selected group, refreshes with published results and stays off knockout draws', async () => {
  const groups = [{ id: 'a', name: 'Group A' }, { id: 'b', name: 'Group B' }];
  const entries = groups.flatMap(group => [2, 1].map(seed => ({
    id: group.id + seed, group_id: group.id, seed_number: seed, player_one_name: group.name + seed, player_two_name: 'Partner ' + seed,
  })));
  const matches = groups.map(({ id }) => ({
    id, group_id: id, entry_one_id: id + 1, entry_two_id: id + 2, status: 'scheduled',
  }));
  const opening = data.nativeDrawSections(matches, entries, [], groups, []);
  const scored = data.nativeDrawSections([matches[0], { ...matches[1], status: 'completed', winner_entry_id: 'b2' }], entries, [], groups, [
    { group_id: 'b', entry_id: 'b1', position: 2, played: 1, won: 0, lost: 1, standings_points: 0 },
    { group_id: 'b', entry_id: 'b2', position: 1, played: 1, won: 1, lost: 0, standings_points: 2 },
  ]);
  let renderer;
  const render = (draw, props) => React.createElement(board.TournamentDrawBoard, { sections: draw, ...props });
  const button = label => renderer.root.findAllByType('Pressable').find(node => text(node) === label);
  const press = label => act(async () => button(label).props.onPress());
  const cards = () => renderer.root.findAllByType(board.TournamentDrawMatch);
  const rows = () => renderer.root.findAllByType('View').filter(n => n.props.accessible).map(n => n.props.accessibilityLabel);
  try {
    await act(async () => { renderer = create(render(opening)); });
    assert.equal(cards().length, 1);
    assert.equal(button('Standings').props.accessibilityRole, 'tab');
    await press('Standings');
    assert.equal(cards().length, 0);
    assert.equal(rows().length, 2);
    assert.match(rows()[0], /Unranked, Group A1 and Partner 1, played 0, won 0, lost 0, 0 points/);
    await press('Group B');
    assert.equal(button('Standings').props.accessibilityState.selected, true);
    assert.ok(rows().every(label => label.includes('Group B')));
    await act(async () => renderer.update(render(scored)));
    assert.match(rows()[0], /Position 1, Group B2 and Partner 2, played 1, won 1, lost 0, 2 points/);
    assert.match(rows()[1], /Position 2, Group B1 and Partner 1, played 1, won 0, lost 1, 0 points/);
    await press('Group matches');
    assert.equal(cards()[0].props.match.id, 'b');
    await press('Standings');
    await act(async () => renderer.update(render(scored, { matchId: 'a' })));
    assert.equal(cards()[0].props.match.id, 'a');
    await act(async () => renderer.update(render(opening, { results: true })));
    assert.match(text(renderer.root), /No results yet/);
    await act(async () => renderer.update(render(sections)));
    assert.equal(button('Standings'), undefined);
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

test('missing standings never turn completed group matches into zero scores', () => {
  const entries = [{ id: 'a', group_id: 'g', team_name: 'Team A' }];
  for (const status of ['completed', 'retired', 'walkover']) {
    const [group] = data.nativeDrawSections([{ id: 'm', group_id: 'g', status }], entries, [], [{ id: 'g' }], []);
    assert.equal(group.standings.length, 0);
  }
  const pool = fixture.roundRobin.RoundRobin;
  const [played] = data.rankedinDrawSections([{ BaseType: 'RoundRobin', RoundRobin: { ...pool, Standings: [] } }]);
  assert.equal(played.standings.length, 0);
  const Pool = pool.Pool.map(row => [row[0]]);
  const [upcoming] = data.rankedinDrawSections([{ BaseType: 'RoundRobin', RoundRobin: { Pool } }]);
  assert.equal(upcoming.standings.length, 6);
  assert.equal(upcoming.standings[0].position, null);
  const [ranked] = data.rankedinDrawSections([fixture.roundRobin]);
  assert.equal(ranked.standings[0].points, pool.Standings[0].MatchPoints);
});
