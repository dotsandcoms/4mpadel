const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{create,act}=require('react-test-renderer');global.IS_REACT_ACT_ENVIRONMENT=true;
const native=Object.fromEntries(['Pressable','ScrollView','Text','View','ActivityIndicator','Modal'].map(n=>[n,n]));native.StyleSheet={create:x=>x};native.useWindowDimensions=()=>({width:390,height:844,fontScale:1});native.AppState={addEventListener:()=>({remove(){}})};
function load(file,deps={}){const m={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{module:m,exports:m.exports,require:id=>id==='react'?React:id==='react/jsx-runtime'?require(id):id==='react-native'?native:deps[id]||{},console,Map,Set,Date,Intl,setInterval,clearInterval});return m.exports;}
const data=load('src/lib/tournament-draw.ts'),fixture=require('./fixtures/tournament-draw.json'),sections=data.rankedinDrawSections(fixture.draw),theme={'@/theme/tokens':{lightBrand:{}},'@expo/vector-icons':{Ionicons:'Icon'},'expo-image':{Image:'Image'}};
const bracket=load('src/components/events/tournament-bracket.tsx',theme);
const board=load('src/components/events/tournament-draw.tsx',{...theme,'./tournament-bracket':bracket,'@/lib/tournament-draw':data,'expo-router':{useRouter:()=>({push(){}})},'@/lib/player-hub':{localPlayerCountryFlag:()=>''},'expo-image':{Image:'Image'}});
const drawExport = load('src/lib/tournament-draw-export.ts', { './tournament-draw': data });
function text(node){return typeof node==='string'?node:node?.children?.map(text).join('')||'';}
test('published bracket shows every round and pending match; selecting a card preserves its round and identity',async()=>{let chosen,r;try{await act(async()=>{r=create(React.createElement(bracket.TournamentBracket,{section:sections[0],renderMatch:()=>null,onMatch:(match,round)=>{chosen={match,round};}}));});const cards=r.root.findAllByType('Pressable');assert.equal(cards.length,sections[0].rounds.reduce((n,round)=>n+round.matches.length,0));const final=sections[0].rounds.at(-1);cards.at(-1).props.onPress();assert.equal(chosen.match.id,final.matches.at(-1).id);assert.equal(chosen.round.id,final.id);}finally{if(r)await act(async()=>r.unmount());}});
test('the event opens a full draw, switches divisions there and saves every stage of the selected division', async () => {
  const choices = [
    { id: 'men', classId: 'men', name: 'Men’s Open' },
    { id: 'women', classId: 'women', name: 'Women’s Open', publishedAt: '2026-12-05T23:00:00Z' },
    { id: 'women-consolation', classId: 'women', name: 'Women’s Open · Consolation', divisionName: 'Women’s Open', publishedAt: '2026-12-07T12:00:00Z' },
  ];
  const fetched = [];
  const saved = [];
  const { TournamentDraw } = load('src/components/events/tournament-draw.tsx', {
    ...theme,
    'react-native-gesture-handler': { GestureHandlerRootView: 'RootView' },
    'react-native-safe-area-context': { SafeAreaProvider: 'SafeAreaProvider', SafeAreaView: 'SafeAreaView' },
    './zoomable-draw': { ZoomableDraw: 'ZoomableDraw' },
    './division-picker': load('src/components/events/division-picker.tsx', theme),
    '@/lib/tournament-draw': data,
    '@/lib/tournament-draw-export': drawExport,
    '@/lib/event-pdf-export': {
      exportEventPdf: async (...args) => saved.push(args),
      read4mPdfLogo: async () => 'data:image/png;base64,YnJhbmQ=',
    },
    '@/lib/tournament-draw-data': {
      fetchTournamentDrawChoices: async () => choices,
      fetchTournamentDraw: async (event, source, choice) => {
        fetched.push([event.id, choice.id]);
        return { sections, updatedAt: null, stale: false };
      },
    },
    'expo-router': { useRouter: () => ({ push() {} }) },
    '@/lib/player-hub': { localPlayerCountryFlag: () => '' },
  });
  let tree;
  try {
    await act(async () => { tree = create(React.createElement(TournamentDraw, {
      event: { id: 503, event_name: 'Finals & Friends' }, source: 'native', directory: [], refreshKey: 1,
    })); });
    await act(async () => tree.root.findAllByType('Pressable').find(node => text(node) === 'Open full draw').props.onPress());
    const modal = () => tree.root.findByType('Modal');
    const button = name => modal().findAllByType('Pressable').find(node => node.props.accessibilityLabel === name || text(node) === name);
    await act(async () => button('Division, Men’s Open').props.onPress());
    await act(async () => button('Women’s Open').props.onPress());
    assert.ok(button('Division, Women’s Open'));
    assert.ok(modal().findByType('ZoomableDraw'));
    assert.deepEqual(fetched, [[503, 'men'], [503, 'women']]);
    await act(async () => button('Save full draw as PDF').props.onPress());
    assert.deepEqual(fetched.at(-1), [503, 'women-consolation']);
    assert.equal(saved[0][2], 'draw');
    assert.match(saved[0][0], /Finals &amp; Friends/);
    assert.match(saved[0][0], /<img src="data:image\/png;base64,YnJhbmQ=" alt="4M Padel">/);
    assert.match(saved[0][0], /<h2>Main draw<\/h2>\s*<p class="draw-publication">Published 6 December 2026<\/p>/);
    assert.match(saved[0][0], /Women’s Open · Consolation · Main draw<\/h2>\s*<p class="draw-publication">Published 7 December 2026<\/p>/);
    assert.match(saved[0][0], /class="knockout-bracket"/);
    assert.match(saved[0][0], /<polyline data-from=/);
    const { width, height } = saved[0][3];
    assert.deepEqual([width, height].sort((a, b) => a - b), [595, 842]);
    assert.equal((saved[0][0].match(/class="draw-page"/g) || []).length, 1);
    for (const round of sections[0].rounds) assert.ok(saved[0][0].includes(round.name));
    const final = sections[0].rounds.at(-1);
    await act(async () => modal().findByType('ZoomableDraw').props.onMatch(final.matches.at(-1), final));
    assert.ok(button('Back to bracket'));
    await act(async () => button('Close full draw').props.onPress());
    assert.equal(tree.root.findAllByType('Modal').length, 0);
    assert.ok(tree.root.findAllByType('Pressable').some(node => node.props.accessibilityLabel === 'Division, Women’s Open'));

    // A personal fixture link selects its placement section on arrival.
    const target = sections[1].rounds[0].matches[0];
    const linked = refreshKey => React.createElement(TournamentDraw, {
      event: { id: 503, event_name: 'Finals & Friends' }, source: 'native', directory: [],
      matchId: target.id, divisionId: 'women', refreshKey,
    });
    await act(async () => tree.update(linked(2)));
    const zoom = modal().findByType('ZoomableDraw');
    assert.equal(zoom.props.section.id, sections[1].id);
    assert.equal(zoom.props.matchId, target.id);
    assert.equal(zoom.props.renderMatch(target).props.highlighted, true);
    await act(async () => button('Close full draw').props.onPress());
    await act(async () => tree.update(linked(3)));
    assert.equal(tree.root.findAllByType('Modal').length, 0);
    await act(async () => tree.update(React.cloneElement(linked(4), { matchId: undefined })));
    await act(async () => tree.root.findAllByType('Pressable').find(node => text(node) === 'Open full draw').props.onPress());
    const normal = modal().findByType('ZoomableDraw');
    const first = sections[0].rounds[0].matches[0];
    assert.equal(normal.props.matchId, first.id);
    assert.equal(normal.props.renderMatch(first).props.highlighted, false);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});
test('the draw PDF uses published winner routes and keeps pool standings in the same download', () => {
  const [first, second] = sections[0].rounds[0].matches;
  const final = sections[0].rounds.at(-1).matches[0];
  const bracket = {
    ...sections[0],
    rounds: [
      { id: 'opening', name: 'Opening round', matches: [
        { ...first, winnerToMatchId: final.id, winner: 1 },
        { ...second, winnerToMatchId: null },
      ] },
      { id: 'final', name: 'Final', matches: [final] },
    ],
  };
  const pool = {
    id: 'pool', name: 'Pool A', kind: 'group', rounds: [],
    standings: [{ team: first.one, position: 1, played: 3, won: 3, lost: 0, points: 9 }],
  };
  const { html } = drawExport.tournamentDrawPdf('Club Open', 'Doubles', [{ name: 'Doubles', sections: [pool, bracket] }]);
  assert.deepEqual(Array.from(html.matchAll(/<polyline data-from="([^"]+)" data-to="([^"]+)"/g), match => match.slice(1)), [
    [first.id, final.id],
  ]);
  assert.match(html, /Pool A.*?<th>Points<\/th>/s);
  assert.match(html, /Opening round.*?Final/s);
  assert.match(html, /class="team winner"/);
  assert.doesNotMatch(html, /Published \d/);
  const dated = drawExport.tournamentDrawPdf('Club Open', 'Doubles', [
    { name: 'Doubles', publishedAt: '2026-12-08T11:00:00Z', sections: [pool, bracket] },
  ]);
  assert.match(dated.html, /Doubles · Tournament draw · Published 8 December 2026/);
  assert.equal((dated.html.match(/Published 8 December 2026/g) || []).length, 1);
});

test('full draw fits a tall bracket on open, preserves manual zoom, and fits again on request', async () => {
  const makeGesture = () => ({
    maxPointers() { return this; },
    minDistance() { return this; },
    onStart(callback) { this.start = callback; return this; },
    onUpdate(callback) { this.update = callback; return this; },
  });
  const pan = makeGesture(), pinch = makeGesture();
  let reactToLayout, readStyle, previousFit = null;
  const { ZoomableDraw } = load('src/components/events/zoomable-draw.tsx', {
    ...theme,
    './tournament-bracket': { TournamentBracket: 'TournamentBracket' },
    'react-native-gesture-handler': {
      GestureDetector: 'GestureDetector',
      Gesture: { Pan: () => pan, Pinch: () => pinch, Simultaneous: () => ({}) },
    },
    'react-native-reanimated': {
      __esModule: true,
      default: { View: 'AnimatedView' },
      useSharedValue: value => ({ value }),
      useAnimatedStyle: callback => { readStyle = callback; return {}; },
      useAnimatedReaction: (read, react) => {
        reactToLayout = () => {
          const fit = read();
          react(fit, previousFit);
          previousFit = fit;
        };
      },
    },
  });
  let screen;
  try {
    await act(async () => { screen = create(React.createElement(ZoomableDraw, {
      section: sections[0], renderMatch: () => null, onMatch() {},
    })); });
    const layout = (width, height) => ({ nativeEvent: { layout: { width, height } } });
    const viewport = screen.root.findAllByType('AnimatedView')[0];
    const canvas = screen.root.findByType('TournamentBracket');
    const scale = () => readStyle().transform[2].scale;
    const button = label => screen.root.findByProps({ accessibilityLabel: label });
    viewport.props.onLayout(layout(380, 500));
    reactToLayout();
    assert.equal(readStyle().opacity, 0);
    canvas.props.onLayout(layout(1740, 5150));
    reactToLayout();
    assert.equal(scale(), 432 / 5150);
    assert.equal(readStyle().opacity, 1);
    assert.ok(readStyle().transform[0].translateX > 0);
    // A personal link follows the measured card even deep in a tall bracket.
    canvas.props.onMatchLayout({ left: 350, top: 2170, width: 322, height: 390 });
    reactToLayout();
    assert.ok(scale() > .6);
    assert.equal(readStyle().transform[0].translateX, -350 * scale());
    assert.equal(readStyle().transform[1].translateY, -2170 * scale());
    button('Fit full draw').props.onPress();
    canvas.props.onMatchLayout({ left: 350, top: 2200, width: 322, height: 390 });
    reactToLayout();
    button('Zoom out').props.onPress();
    assert.equal(scale(), 432 / 5150);
    pinch.start();
    pinch.update({ focalX: 180, focalY: 200, scale: 4 });
    const zoomed = scale();
    assert.equal(zoomed, 4 * 432 / 5150);
    assert.ok(readStyle().transform[1].translateY < 0);
    viewport.props.onLayout(layout(420, 600));
    reactToLayout();
    assert.equal(scale(), zoomed);
    button('Fit full draw').props.onPress();
    assert.equal(scale(), 532 / 5150);
    button('Zoom in').props.onPress();
    assert.ok(scale() > 532 / 5150);
  } finally {
    if (screen) await act(async () => screen.unmount());
  }
});

test('group tables and Results do not offer a misleading knockout bracket',async()=>{let r;try{await act(async()=>{r=create(React.createElement(board.TournamentDrawBoard,{sections:[{id:'pool',name:'Pool A',kind:'group',rounds:[],standings:[]}]}));});assert(!r.root.findAllByType('Pressable').some(n=>text(n)==='Bracket view'));await act(async()=>r.update(React.createElement(board.TournamentDrawBoard,{sections,results:true})));assert(!r.root.findAllByType('Pressable').some(n=>text(n)==='Bracket view'));}finally{if(r)await act(async()=>r.unmount());}});
test('Results opens with the championship final and works backwards without changing the bracket',async()=>{let r;const before=JSON.stringify(sections);const completed=sections.map(section=>({...section,rounds:section.rounds.map(round=>({...round,matches:round.matches.map(match=>({...match,completed:true}))}))}));try{await act(async()=>{r=create(React.createElement(board.TournamentDrawBoard,{sections:completed,results:true}));});const cards=r.root.findAllByType(board.TournamentDrawMatch);assert.equal(cards[0].props.roundLabel,'Final');const chips=r.root.findAllByType('Pressable').map(text);assert(chips.indexOf('Final')<chips.indexOf('Semifinals'));assert(chips.indexOf('Semifinals')<chips.indexOf('Quarterfinals'));assert.equal(JSON.stringify(sections),before);const current=data.orderedResultRounds([{id:'third',name:'3rd place playoff',matches:[{round:3}]},{id:'final',name:'Final',matches:[{round:3}]},{id:'semi',name:'Semifinals',matches:[{round:2}]}]);assert.deepEqual(Array.from(current,r=>r.name),['Final','3rd place playoff','Semifinals']);}finally{if(r)await act(async()=>r.unmount());}});

test('the bracket reuses the draw card with individual names, photos and initials', async () => {
  const match = {
    ...sections[0].rounds[0].matches[0],
    one: {
      players: [
        { id: '1', name: 'A very long player name', photo: 'https://example.test/photo.jpg' },
        { id: '2', name: 'Another long player name', photo: null },
      ],
      seed: null,
      placeholder: null,
    },
  };
  let tree;
  try {
    await act(async () => {
      tree = create(React.createElement(bracket.TournamentBracket, {
        section: { ...sections[0], rounds: [{ ...sections[0].rounds[0], matches: [match] }] },
        renderMatch: item => React.createElement(board.TournamentDrawMatch, { match: item, linkPlayers: false }),
        onMatch() {},
      }));
    });
    const card = tree.root.findByType(board.TournamentDrawMatch);
    const image = card.findByType('Image');
    assert.equal(image.props.source.uri, 'https://example.test/photo.jpg');
    const labels = card.findAllByType('Text');
    for (const name of ['A very long player name', 'Another long player name']) {
      const row = labels.find(node => text(node) === name);
      assert.ok(row);
      assert.equal(row.props.numberOfLines, undefined);
    }
    assert.ok(labels.some(node => text(node) === 'Al'));
    await act(async () => image.props.onError());
    assert.ok(card.findAllByType('Text').some(node => text(node) === 'Av'));
    assert.equal(card.findAllByType('Image').length, 0);
    assert.equal(tree.root.findAllByType('Pressable').length, 1);
  } finally {
    if (tree) await act(async () => tree.unmount());
  }
});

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

test('the full draw PDF shows an unranked team before play begins', () => {
  const groups = data.nativeDrawSections([], [{ id: 'a', group_id: 'g', team_name: 'First pair' }], [], [{ id: 'g', name: 'Group A' }], []);
  const { html } = drawExport.tournamentDrawPdf('Club Open', 'Doubles', [{ name: 'Doubles', sections: groups }]);
  assert.match(html, /<td>–<\/td><td>First pair<\/td>/);
});
