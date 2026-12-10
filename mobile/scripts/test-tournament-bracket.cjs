const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{create,act}=require('react-test-renderer');global.IS_REACT_ACT_ENVIRONMENT=true;
const native=Object.fromEntries(['Pressable','ScrollView','Text','View','ActivityIndicator'].map(n=>[n,n]));native.StyleSheet={create:x=>x};native.useWindowDimensions=()=>({width:390,height:844,fontScale:1});native.AppState={addEventListener:()=>({remove(){}})};
function load(file,deps={}){const m={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{module:m,exports:m.exports,require:id=>id==='react'?React:id==='react/jsx-runtime'?require(id):id==='react-native'?(deps[id]||native):deps[id]||{},console,Map,Set,Date,Intl,setInterval,clearInterval});return m.exports;}
const data=load('src/lib/tournament-draw.ts'),fixture=require('./fixtures/tournament-draw.json'),sections=data.rankedinDrawSections(fixture.draw),theme={'@/theme/tokens':{lightBrand:{}},'@expo/vector-icons':{Ionicons:'Icon'},'expo-image':{Image:'Image'}};
const bracket=load('src/components/events/tournament-bracket.tsx',theme);
const board=load('src/components/events/tournament-draw.tsx',{...theme,'./tournament-bracket':bracket,'@/lib/tournament-draw':data,'expo-router':{useRouter:()=>({push(){}})},'@/lib/player-hub':{localPlayerCountryFlag:()=>''},'expo-image':{Image:'Image'}});
function text(node){return typeof node==='string'?node:node?.children?.map(text).join('')||'';}
test('published bracket shows every round and pending match; selecting a card preserves its round and identity',async()=>{let chosen,r;try{await act(async()=>{r=create(React.createElement(bracket.TournamentBracket,{section:sections[0],onMatch:(match,round)=>{chosen={match,round};}}));});const cards=r.root.findAllByType('Pressable');assert.equal(cards.length,sections[0].rounds.reduce((n,round)=>n+round.matches.length,0));const final=sections[0].rounds.at(-1);cards.at(-1).props.onPress();assert.equal(chosen.match.id,final.matches.at(-1).id);assert.equal(chosen.round.id,final.id);}finally{if(r)await act(async()=>r.unmount());}});
test('Draws switches between list and bracket; tapping the final returns to full match details',async()=>{let r;try{await act(async()=>{r=create(React.createElement(board.TournamentDrawBoard,{sections}));});const bracketButton=()=>r.root.findAllByType('Pressable').find(n=>text(n)==='Bracket view');assert(bracketButton());await act(async()=>bracketButton().props.onPress());let cards=r.root.findAllByType('Pressable').filter(n=>n.props.accessibilityLabel?.includes('View full match details'));assert.equal(cards.length,7);await act(async()=>cards.at(-1).props.onPress());assert(r.root.findAllByType('Pressable').find(n=>text(n)==='List view').props.accessibilityState.selected);const final=sections[0].rounds.at(-1).matches.at(-1);assert(r.root.findAllByType(board.TournamentDrawMatch).some(n=>n.props.match.id===final.id&&n.props.highlighted));}finally{if(r)await act(async()=>r.unmount());}});
test('group tables and Results do not offer a misleading knockout bracket',async()=>{let r;try{await act(async()=>{r=create(React.createElement(board.TournamentDrawBoard,{sections:[{id:'pool',name:'Pool A',kind:'group',rounds:[],standings:[]}]}));});assert(!r.root.findAllByType('Pressable').some(n=>text(n)==='Bracket view'));await act(async()=>r.update(React.createElement(board.TournamentDrawBoard,{sections,results:true})));assert(!r.root.findAllByType('Pressable').some(n=>text(n)==='Bracket view'));}finally{if(r)await act(async()=>r.unmount());}});
test('Results opens with the championship final and works backwards without changing the bracket',async()=>{let r;const before=JSON.stringify(sections);const completed=sections.map(section=>({...section,rounds:section.rounds.map(round=>({...round,matches:round.matches.map(match=>({...match,completed:true}))}))}));try{await act(async()=>{r=create(React.createElement(board.TournamentDrawBoard,{sections:completed,results:true}));});const cards=r.root.findAllByType(board.TournamentDrawMatch);assert.equal(cards[0].props.roundLabel,'Final');const chips=r.root.findAllByType('Pressable').map(text);assert(chips.indexOf('Final')<chips.indexOf('Semifinals'));assert(chips.indexOf('Semifinals')<chips.indexOf('Quarterfinals'));assert.equal(JSON.stringify(sections),before);const current=data.orderedResultRounds([{id:'third',name:'3rd place playoff',matches:[{round:3}]},{id:'final',name:'Final',matches:[{round:3}]},{id:'semi',name:'Semifinals',matches:[{round:2}]}]);assert.deepEqual(Array.from(current,r=>r.name),['Final','3rd place playoff','Semifinals']);}finally{if(r)await act(async()=>r.unmount());}});

test('bracket team labels stay one line and profile photos have an initials fallback',async()=>{let r;const match={...sections[0].rounds[0].matches[0],one:{players:[{id:'1',name:'A very long player name',photo:'https://example.test/photo.jpg'},{id:'2',name:'Another long player name',photo:null}],seed:null,placeholder:null}};try{await act(async()=>{r=create(React.createElement(bracket.TournamentBracket,{section:{...sections[0],rounds:[{...sections[0].rounds[0],matches:[match]}]},onMatch(){}}));});assert(r.root.findAllByType('Image').length);const labels=r.root.findAllByType('Text').filter(n=>n.props.ellipsizeMode==='tail');assert.equal(labels.length,2);assert(labels.every(n=>n.props.numberOfLines===1));assert(r.root.findAllByType('Text').some(n=>text(n)==='AL'));const label=r.root.findByType('Pressable').props.accessibilityLabel;assert(label.includes('A very long player name'));assert(label.includes('Another long player name'));}finally{if(r)await act(async()=>r.unmount());}});


test('a new target clears the previously selected bracket match on a warm board', async () => {
  let renderer;
  const draw = sections[0];
  const firstRound = draw.rounds[0];
  const target = firstRound.matches[0].id;
  const button = label => renderer.root.findAllByType('Pressable').find(node => text(node) === label);
  try {
    await act(async () => {
      renderer = create(React.createElement(board.TournamentDrawBoard, { sections }));
    });
    await act(async () => button('Bracket view').props.onPress());
    const matchButtons = renderer.root.findAllByType('Pressable')
      .filter(node => node.props.accessibilityLabel?.includes('View full match details'));
    await act(async () => matchButtons.at(-1).props.onPress());
    await act(async () => button('Bracket view').props.onPress());

    await act(async () => renderer.update(React.createElement(board.TournamentDrawBoard, { sections, matchId: target })));
    assert.equal(button('List view').props.accessibilityState.selected, true);
    const visibleCards = renderer.root.findAllByType(board.TournamentDrawMatch);
    assert.deepEqual(visibleCards.filter(node => node.props.highlighted)
      .map(node => [node.props.match.id, node.props.roundLabel]), [[target, firstRound.name]]);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('a warm event opens the exact published plate draw even when the route hints at another draw and division', async () => {
  const event = { id: 410 };
  const open = '40c07e11-940f-4116-9bf3-136c95ac0001';
  const mixed = '40c07e11-940f-4116-9bf3-136c95ac0002';
  const main = '40c07e11-940f-4116-9bf3-136c95ac0011';
  const plate = '40c07e11-940f-4116-9bf3-136c95ac0012';
  const other = '40c07e11-940f-4116-9bf3-136c95ac0013';
  const target = '40c07e11-940f-4116-9bf3-136c95ac0051';
  const foreignTarget = '40c07e11-940f-4116-9bf3-136c95ac0052';
  const draftTarget = '40c07e11-940f-4116-9bf3-136c95ac0053';
  const drawRows = [
    { id: main, event_id: 410, status: 'published', division_id: open, draw_kind: 'main', tournament_divisions: { name: 'Fictional Open' } },
    { id: other, event_id: 410, status: 'published', division_id: mixed, draw_kind: 'main', tournament_divisions: { name: 'Fictional Mixed' } },
    { id: plate, event_id: 410, status: 'published', division_id: open, draw_kind: 'consolation', tournament_divisions: { name: 'Fictional Open' } },
    { id: 'foreign', event_id: 411, status: 'published', division_id: open, tournament_divisions: { name: 'Another event' } },
    { id: 'draft', event_id: 410, status: 'draft', division_id: open, tournament_divisions: { name: 'Private draft' } },
  ];
  const matchRows = [{ id: target, draw_id: plate }, { id: foreignTarget, draw_id: 'foreign' }, { id: draftTarget, draw_id: 'draft' }];
  const db = {
    from(table) {
      let rows = table === 'draws' ? drawRows : matchRows;
      const query = {
        select: () => query,
        eq: (name, value) => { rows = rows.filter(row => row[name] === value); return query; },
        in: (name, values) => { rows = rows.filter(row => values.includes(row[name])); return query; },
        order: async () => ({ data: rows, error: null }),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      };
      return query;
    },
  };
  const choiceReader = load('src/lib/tournament-draw-data.ts', { './supabase': { supabase: db } });
  for (const invalidTarget of [foreignTarget, draftTarget]) {
    const choices = await choiceReader.fetchTournamentDrawChoices(event, 'native', invalidTarget);
    assert.deepEqual(Array.from(choices, choice => choice.id), [main, other, plate]);
    assert(choices.every(choice => choice.targetMatchId === undefined));
  }

  const visited = [];
  const team = name => ({ players: [{ name, id: null, photo: null, country: null }], seed: null, placeholder: null });
  const drawFor = choice => [{
    id: choice.id, name: choice.name, kind: 'knockout', standings: [],
    rounds: [{
      id: 'final', name: 'Final', matches: [{
        id: choice.id === plate ? target : 'ordinary-match',
        one: team('Fictional Player One'), two: team('Fictional Player Two'),
        start: '2026-12-11T07:30:00Z', court: 'Fictional Court 4',
        status: 'Scheduled', completed: false, scores: [], summary: false, winner: null, round: 1, order: 1,
      }],
    }],
  }];
  const { TournamentDraw, TournamentDrawMatch } = load('src/components/events/tournament-draw.tsx', {
    ...theme,
    './tournament-bracket': bracket,
    '@/lib/tournament-draw': data,
    '@/lib/player-hub': { localPlayerCountryFlag: () => '' },
    '@/lib/tournament-draw-data': {
      fetchTournamentDrawChoices: choiceReader.fetchTournamentDrawChoices,
      async fetchTournamentDraw(_event, _source, choice) {
        visited.push(choice.id);
        return { sections: drawFor(choice), updatedAt: null, stale: false };
      },
    },
    'expo-router': { useRouter: () => ({ push() {} }) },
  });
  const reveals = [];
  const directory = [];
  const render = props => React.createElement(TournamentDraw, {
    event, directory, refreshKey: 0, source: 'native',
    onRevealMatch: card => reveals.push(card), ...props,
  });
  const node = { attached: true };
  const selectedDraw = () => renderer.root.findAllByType('Pressable')
    .find(button => button.props.accessibilityState?.selected && text(button).startsWith('Fictional'));
  let renderer;
  try {
    await act(async () => { renderer = create(render({ choiceId: main, divisionId: open }), { createNodeMock: () => node }); });
    assert.equal(text(selectedDraw()), 'Fictional Open');
    const visitedBeforeRoute = visited.length;
    await act(async () => renderer.update(render({ choiceId: other, divisionId: mixed, matchId: target })));
    assert.deepEqual(visited.slice(visitedBeforeRoute), [plate]);
    assert.equal(text(selectedDraw()), 'Fictional Open · Consolation');
    const match = renderer.root.findByType(TournamentDrawMatch);
    assert.equal(match.props.match.id, target);
    assert.equal(match.props.highlighted, true);
    assert.match(text(match), /09:30 SAST.*Fictional Court 4/);
    const anchor = match.findAllByType('View').find(element => !!element.props.onLayout);
    await act(async () => { anchor.props.onLayout(); anchor.props.onLayout(); });
    assert.deepEqual(reveals, [node]);

    const mixedChoice = renderer.root.findAllByType('Pressable').find(button => text(button) === 'Fictional Mixed');
    await act(async () => mixedChoice.props.onPress());
    await act(async () => renderer.update(render({ choiceId: other, divisionId: mixed, matchId: target, refreshKey: 1 })));
    assert.equal(text(selectedDraw()), 'Fictional Mixed');
    assert.equal(renderer.root.findByType(TournamentDrawMatch).props.highlighted, false);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});

test('event refresh preserves a verified draw until the provider, event, or signed-in player changes', async () => {
  const input = { id: '410', tab: 'Draws', drawSource: 'native', match: '10000000-0000-4000-8000-000000000001' };
  const drawSource = load('src/lib/event-draws.ts');
  const owner = { user: { id: 'fictional-owner-one' } };
  const noop = () => {};
  const auth = { getSession: async () => ({ data: { session: owner } }) };
  let receiveAuth, receiveAppState, resolveEvent, queuedDelay = false;
  auth.onAuthStateChange = callback => {
    receiveAuth = callback;
    return { data: { subscription: { unsubscribe: noop } } };
  };

  const moves = [], scrollContent = {};
  const screenNative = {
    ...native, AppState: { addEventListener(_name, callback) { receiveAppState = callback; return { remove: noop }; } },
    RefreshControl: 'RefreshControl', Modal: 'Modal',
    ScrollView: React.forwardRef(function ScreenScroll({ innerViewRef, refreshControl, children }, ref) {
      React.useImperativeHandle(ref, () => ({ scrollTo: move => moves.push(move) }), []);
      React.useLayoutEffect(() => { innerViewRef.current = scrollContent; return () => { innerViewRef.current = null; }; }, [innerViewRef]);
      return React.createElement('ScrollView', null, refreshControl, children);
    }),
  };
  const respond = async id => {
    if (queuedDelay) await new Promise(resolve => { resolveEvent = resolve; });
    return { id: Number(id), event_name: 'Fictional Open', is_manual: true, rankedin_id: '4100' };
  };
  const elements = (...names) => Object.fromEntries(names.map(name => [name, name]));
  function DrawProbe(props) {
    const [round, setRound] = React.useState('First round');
    return React.createElement('Pressable', { onPress: () => setRound('Selected round') },
      React.createElement('Text', null, round));
  }
  const screen = load('src/app/(tabs)/(calendar)/events/[id].tsx', {
    ...theme,
    'react-native': screenNative,
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    'expo-router': {
      useRouter: () => ({}), useLocalSearchParams: () => input,
      useFocusEffect: callback => React.useEffect(callback, [callback]),
    },
    '@/theme/sapa': { lightSapaTone: () => ({ fill: '', text: '', border: '' }) },
    '@/lib/supabase': { supabase: { auth } },
    '@/lib/analytics': { trackEvent: noop },
    '@/lib/federation-branding': { fetchEventFederationBranding: async () => null },
    '@/lib/event-draws': drawSource,
    '@/lib/events': {
      fetchEvent: respond, fetchDivisions: async () => [], fetchPublicEntries: async () => [],
      fetchEventOrganisation: async () => null, fetchEventPlayerRankings: async () => [],
      currentEmail: async () => null,
      fetchDrawStatus: async (event, preferNative) => ({ source: drawSource.eventDrawSource(event, preferNative), hasDraw: true }),
    },
    '@/lib/event-rules': { registrationState: () => 'closed', entryFee: () => 0 },
    '@/lib/home': { eventLocation: () => 'Fictional courts', formatEventRange: () => '10 December' },
    '@/lib/event-teams': { buildEventTeams: () => [] },
    '@/hooks/use-tab-scene-padding': { useTabScenePadding: () => 0 },
    '@/components/events/tournament-draw': { TournamentDraw: DrawProbe },
    '@/components/events/event-ui': elements('Notice'),
    '@/components/events/website-ui': { ...elements('EventIcon', 'CircleAction', 'EventAccent', 'WebsiteHeader'), EventText: 'Text' },
    '@/components/events/event-timeline': elements('EventTimeline', 'RegistrationCountdown'),
    '@/components/events/event-title': elements('EventTitle'),
    '@/components/messaging/entry-buttons': elements('EventMessagesButton'),
    '@/components/events/follow-tournament': elements('EventNotificationBell'),
    '@/components/guided-tour': elements('TourTarget', 'TourScrollScope', 'ContextualTip'),
  }).default;
  const render = () => React.createElement(screen);
  const draw = () => renderer.root.findByType(DrawProbe);
  const tab = label => renderer.root.findAllByType('Pressable').find(node => node.props.accessibilityRole === 'tab' && text(node) === label);
  const refreshControl = () => renderer.root.findByType('RefreshControl');
  const finishEventRequest = async () => {
    queuedDelay = false;
    await act(async () => resolveEvent());
  };

  let renderer;
  try {
    await act(async () => { renderer = create(render()); });
    await act(async () => draw().findByType('Pressable').props.onPress());
    const revision = draw().props.refreshKey;

    queuedDelay = true;
    await act(async () => refreshControl().props.onRefresh());
    assert.equal(refreshControl().props.refreshing, true);
    assert.equal(text(draw()), 'Selected round');
    assert.equal(draw().props.refreshKey, revision);
    await finishEventRequest();
    assert.equal(refreshControl().props.refreshing, false);
    assert.equal(text(draw()), 'Selected round');
    assert.ok(draw().props.refreshKey > revision);

    queuedDelay = true;
    await act(async () => receiveAppState('active'));
    assert.equal(refreshControl().props.refreshing, false);
    assert.equal(text(draw()), 'Selected round');
    await finishEventRequest();

    let finishMeasure;
    const card = { measureLayout(relative, success) { assert.equal(relative, scrollContent); finishMeasure = success; } };
    draw().props.onRevealMatch(card);
    finishMeasure(0, 100);
    assert.equal(moves.length, 1);
    draw().props.onRevealMatch(card);
    await act(async () => tab('Results').props.onPress());
    finishMeasure(0, 100);
    assert.equal(moves.length, 1);

    queuedDelay = true;
    input.drawSource = 'rankedin';
    await act(async () => renderer.update(render()));
    assert.equal(renderer.root.findAllByType(DrawProbe).length, 0);
    await finishEventRequest();
    assert.equal(draw().props.source, 'rankedin');
    assert.equal(text(draw()), 'First round');

    queuedDelay = true;
    await act(async () => receiveAuth('SIGNED_IN', { user: { id: 'fictional-owner-two' } }));
    assert.equal(renderer.root.findAllByType(DrawProbe).length, 0);
    await finishEventRequest();
    assert.equal(draw().props.event.id, 410);

    queuedDelay = true;
    input.id = '411';
    await act(async () => renderer.update(render()));
    assert.equal(renderer.root.findAllByType(DrawProbe).length, 0);
    await finishEventRequest();
    assert.equal(draw().props.event.id, 411);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
  }
});
