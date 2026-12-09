const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{create,act}=require('react-test-renderer');global.IS_REACT_ACT_ENVIRONMENT=true;
const native=Object.fromEntries(['Pressable','ScrollView','Text','View','ActivityIndicator','Modal'].map(n=>[n,n]));native.StyleSheet={create:x=>x};native.useWindowDimensions=()=>({width:390,height:844,fontScale:1});native.AppState={addEventListener:()=>({remove(){}})};
function load(file,deps={}){const m={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{module:m,exports:m.exports,require:id=>id==='react'?React:id==='react/jsx-runtime'?require(id):id==='react-native'?native:deps[id]||{},console,Map,Set,Date,Intl,setInterval,clearInterval});return m.exports;}
const data=load('src/lib/tournament-draw.ts'),fixture=require('./fixtures/tournament-draw.json'),sections=data.rankedinDrawSections(fixture.draw),theme={'@/theme/tokens':{lightBrand:{}},'@expo/vector-icons':{Ionicons:'Icon'},'expo-image':{Image:'Image'}};
const bracket=load('src/components/events/tournament-bracket.tsx',theme);
const board=load('src/components/events/tournament-draw.tsx',{...theme,'./tournament-bracket':bracket,'@/lib/tournament-draw':data,'expo-router':{useRouter:()=>({push(){}})},'@/lib/player-hub':{localPlayerCountryFlag:()=>''},'expo-image':{Image:'Image'}});
function text(node){return typeof node==='string'?node:node?.children?.map(text).join('')||'';}
test('published bracket shows every round and pending match; selecting a card preserves its round and identity',async()=>{let chosen,r;try{await act(async()=>{r=create(React.createElement(bracket.TournamentBracket,{section:sections[0],renderMatch:()=>null,onMatch:(match,round)=>{chosen={match,round};}}));});const cards=r.root.findAllByType('Pressable');assert.equal(cards.length,sections[0].rounds.reduce((n,round)=>n+round.matches.length,0));const final=sections[0].rounds.at(-1);cards.at(-1).props.onPress();assert.equal(chosen.match.id,final.matches.at(-1).id);assert.equal(chosen.round.id,final.id);}finally{if(r)await act(async()=>r.unmount());}});
test('the event opens a full draw, switches divisions there and saves every stage of the selected division', async () => {
  const choices = [
    { id: 'men', classId: 'men', name: 'Men’s Open' },
    { id: 'women', classId: 'women', name: 'Women’s Open' },
    { id: 'women-consolation', classId: 'women', name: 'Women’s Open · Consolation', divisionName: 'Women’s Open' },
  ];
  const fetched = [];
  const saved = [];
  const drawExport = load('src/lib/tournament-draw-export.ts', { './tournament-draw': data });
  const { TournamentDraw } = load('src/components/events/tournament-draw.tsx', {
    ...theme,
    'react-native-gesture-handler': { GestureHandlerRootView: 'RootView' },
    'react-native-safe-area-context': { SafeAreaProvider: 'SafeAreaProvider', SafeAreaView: 'SafeAreaView' },
    './zoomable-draw': { ZoomableDraw: 'ZoomableDraw' },
    '@/lib/tournament-draw': data,
    '@/lib/tournament-draw-export': drawExport,
    '@/lib/event-pdf-export': { exportEventPdf: async (...args) => saved.push(args) },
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
    assert.match(saved[0][0], /Women’s Open · Consolation/);
    for (const round of sections[0].rounds) assert.ok(saved[0][0].includes(round.name));
    const final = sections[0].rounds.at(-1);
    await act(async () => modal().findByType('ZoomableDraw').props.onMatch(final.matches.at(-1), final));
    assert.ok(button('Back to bracket'));
    await act(async () => button('Close full draw').props.onPress());
    assert.equal(tree.root.findAllByType('Modal').length, 0);
    assert.ok(tree.root.findAllByType('Pressable').some(node => node.props.accessibilityLabel === 'Division, Women’s Open'));
  } finally {
    if (tree) await act(async () => tree.unmount());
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
