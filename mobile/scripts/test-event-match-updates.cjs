const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm'), ts=require('typescript');
function load(file, deps={}){const m={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{module:m,exports:m.exports,require:id=>deps[id]||{},URL,Date,Intl});return m.exports;}
const parser=load('src/lib/tournament-draw.ts');
const event={id:521,is_visible:true,registration_access:'public',sanction_status:'approved',is_manual:true,rankedin_id:'75763'};
const choice=(id,source='rankedin')=>({id,classId:id,name:`Division ${id}`,stage:0,strength:0,source,key:`${source}:${id}`});
const catalog=choices=>({eventId:event.id,choices,warning:null});
const match=(id,patch={})=>({id,round:1,order:1,one:{players:[{name:'A'}],placeholder:null},two:{players:[{name:'B'}],placeholder:null},start:null,court:null,status:'Final score',completed:true,scores:[[6,4],[6,3]],summary:false,winner:1,...patch});
const sections=matches=>[{id:'draw',name:'Main draw',rounds:[{id:'final',name:'Final',matches}]}];
function setup({choices={},draw=async()=>({sections:[],stale:false}),rejectSources=[]}={}){const calls=[];const model=load('src/lib/event-match-updates.ts',{'./event-draws':{rankedinEventId:e=>e.rankedin_id||null},'./tournament-draw-data':{fetchTournamentDrawChoices:async(e,source)=>{calls.push(['choices',e.id,source]);if(rejectSources.includes(source))throw Error('offline');return choices[source]||[];},fetchTournamentDraw:async(e,source,c,people)=>{calls.push(['draw',e.id,source,c.id]);return draw(e,source,c,people);}}});return {model,calls};}
test('a hybrid event discovers only published choices for this event and includes both sources in the first batch',async()=>{
 const s=setup({choices:{native:[choice('n1','native'),choice('n2','native')],rankedin:[choice('r1'),choice('r2')]}});
 const c=await s.model.fetchMatchUpdateCatalog(event);assert.equal(c.eventId,521);assert.deepEqual(Array.from(c.choices,x=>x.key),['native:n1','rankedin:r1','native:n2','rankedin:r2']);
 assert.deepEqual(s.calls,[['choices',521,'native'],['choices',521,'rankedin']]);
});
test('an event without a RankedIn identity never makes a RankedIn request',async()=>{const s=setup();await s.model.fetchMatchUpdateCatalog({...event,rankedin_id:null});assert.equal(s.calls.length,1);assert.equal(s.calls[0][2],'native');});
test('hidden, code-protected, unapproved and unknown visibility events are rejected before any reader runs',async()=>{
 const s=setup();for(const patch of [{id:-1},{is_visible:false},{is_visible:undefined},{registration_access:'code'},{registration_access:'private'},{sanction_status:'pending'}])await assert.rejects(s.model.fetchMatchUpdateCatalog({...event,...patch}),/unavailable/);assert.equal(s.calls.length,0);
});
test('a catalog from another event cannot be applied to this event',async()=>{const s=setup();await assert.rejects(s.model.fetchMatchUpdateBatch(event,[],{...catalog([choice('r1')]),eventId:999}),/different event/);assert.equal(s.calls.length,0);});
test('one failing source is reported without discarding another source; both failing is an error',async()=>{
 const s=setup({choices:{rankedin:[choice('r1')]},rejectSources:['native']});const c=await s.model.fetchMatchUpdateCatalog(event);assert.equal(c.choices.length,1);assert.match(c.warning,/4M/);
 await assert.rejects(setup({rejectSources:['native','rankedin']}).model.fetchMatchUpdateCatalog(event),/could not load/);
});
test('batches issue at most two draw requests and advance without losing later choices',async()=>{
 let active=0,max=0;const s=setup({draw:async(e,source,c)=>{active++;max=Math.max(max,active);await Promise.resolve();active--;return {sections:sections([match(c.id)]),stale:false};}});
 const c=catalog([choice('a'),choice('b'),choice('c')]);const first=await s.model.fetchMatchUpdateBatch(event,[],c);assert.equal(first.next,2);assert.equal(first.items.length,2);
 const second=await s.model.fetchMatchUpdateBatch(event,[],c,first.next);assert.equal(second.next,3);assert.equal(second.items[0].match.id,'c');assert.ok(max<=2);
 for(const offset of [-1,1.5,4])await assert.rejects(s.model.fetchMatchUpdateBatch(event,[],c,offset),/Invalid/);
});
test('normalization deduplicates mirrored cells and hides cancelled matches and unresolved future slots',()=>{
 const s=setup();const input=[match('a'),match('a'),match('cancel',{status:'Cancelled'}),match('future',{completed:false,one:{players:[]},two:{players:[]}}),match('one-sided',{completed:false,two:{players:[]}})];
 const updates=s.model.matchUpdatesFromDraw(521,choice('c'),sections(input));assert.equal(updates.length,1);assert.equal(updates[0].match.id,'a');assert.equal(updates[0].match.start,null,'unknown completion time is not fabricated');
});
test('live, scheduled and completed native fixtures remain distinct and score orientation is preserved',()=>{
 const s=setup(),c=choice('n1','native');const fixture={...match('live'),completed:false,status:'Live',scores:[[4,6],[3,2]],winner:null};
 const items=s.model.matchUpdatesFromDraw(521,c,sections([fixture,match('scheduled',{completed:false,status:'Upcoming match',start:'2026-11-10T10:00:00Z'}),match('completed')]));
 const sorted=s.model.sortMatchUpdates(items);assert.deepEqual(Array.from(sorted,x=>x.match.id),['live','scheduled','completed']);assert.equal(sorted[0].choice.source,'native');assert.deepEqual(Array.from(sorted[0].match.scores,set=>Array.from(set)),[[4,6],[3,2]]);
});
test('actual published RankedIn fixtures with false cell flags still produce completed match updates',()=>{
 const s=setup(), fixture=require('./fixtures/tournament-draw-adidas.json');const updates=s.model.matchUpdatesFromDraw(521,choice('178811'),parser.rankedinDrawSections(fixture.knockout));
 const row=updates.find(x=>x.match.id==='6983376');assert.ok(row);assert.equal(row.match.winner,2);assert.deepEqual(Array.from(row.match.scores,set=>Array.from(set)),[[4,6],[3,6]]);
});
test('partial draw failure and stale snapshots are visible; complete failures are not shown as an empty feed',async()=>{
 const s=setup({draw:async(e,source,c)=>{if(c.id==='fail')throw Error('offline');return {sections:sections([match('m')]),stale:true};}});
 const partial=await s.model.fetchMatchUpdateBatch(event,[],catalog([choice('ok'),choice('fail')]));assert.equal(partial.items.length,1);assert.equal(partial.stale,true);assert.ok(partial.warning);
 await assert.rejects(s.model.fetchMatchUpdateBatch(event,[],catalog([choice('fail')])),/could not load/);
});
test('same numeric IDs from different event/source identities cannot collide',()=>{
 const s=setup();const a=s.model.matchUpdatesFromDraw(521,choice('c'),sections([match('1')])),b=s.model.matchUpdatesFromDraw(522,choice('c'),sections([match('1')])),n=s.model.matchUpdatesFromDraw(521,choice('n','native'),sections([match('1')]));
 assert.equal(s.model.sortMatchUpdates([...a,...b,...n]).length,3);
});

test('the tournament list can continue past an unavailable division batch', async () => {
  const { model } = setup({ draw: async (_event, _source, draw) => {
    if (draw.id !== 'published') throw Error('offline');
    return { sections: sections([match('result')]), stale: false };
  } });
  const draws = catalog([choice('failed1'), choice('failed2'), choice('published')]);
  const unavailable = await model.fetchMatchUpdateBatch(event, [], draws, 0, true);
  assert.equal(unavailable.next, 2);
  assert.equal(unavailable.items.length, 0);
  assert.match(unavailable.warning, /could not refresh/);
  const available = await model.fetchMatchUpdateBatch(event, [], draws, unavailable.next, true);
  assert.equal(available.next, 3);
  assert.equal(available.items[0].match.id, 'result');
});

test('status and division filters apply across main and consolation draws', () => {
  const { model } = setup();
  const men = { ...choice('main'), divisionName: 'Men’s Open' };
  const consolation = { ...choice('consolation', 'native'), divisionName: 'Men’s Open' };
  const women = { ...choice('women'), divisionName: 'Ladies Open' };
  const items = [
    ...model.matchUpdatesFromDraw(event.id, men, sections([match('main'), match('bye', { status: 'Bye' })])),
    ...model.matchUpdatesFromDraw(event.id, consolation, sections([match('consolation')])),
    ...model.matchUpdatesFromDraw(event.id, women, sections([match('women'), match('scheduled', { completed: false, status: 'Upcoming match' }), match('live', { completed: false, status: 'Live' })])),
  ];
  const ids = rows => Array.from(rows, item => item.match.id);
  assert.deepEqual(ids(model.filterEventMatches(items, '', 'results')), ['main', 'consolation', 'women']);
  assert.deepEqual(ids(model.filterEventMatches(items, model.matchDivisionKey(men), 'results')), ['main', 'consolation']);
  assert.deepEqual(ids(model.filterEventMatches(items, model.matchDivisionKey(women), 'all')), ['women', 'scheduled', 'live']);
  assert.deepEqual(ids(model.filterEventMatches(items, '', 'upcoming')), ['scheduled']);
});

test('Matches starts with Results, retains search and upcoming fixtures, and opens linked results first', async () => {
  const React = require('react');
  const { create, act } = require('react-test-renderer');
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { model, calls } = setup({
    choices: { rankedin: [choice('1'), choice('2'), choice('3')] },
    draw: async (_event, _source, draw) => ({ sections: sections([
      match(draw.id, draw.id === '3' ? { winner: 2, scores: [[4, 6], [3, 6]] } : {}), ...(draw.id === '3' ? [match('next', {
        completed: false, status: 'Upcoming match', scores: [], winner: null,
        one: { players: [{ name: 'Renée Botha' }] }, two: { players: [{ name: 'Sam Taylor' }] },
        start: '2026-12-04T10:00:00Z', court: 'Gayle Court 4',
      })] : []),
    ]), stale: false }),
  });
  const { lightBrand } = load('src/theme/tokens.ts');
  const dependencies = {
    react: React, 'react/jsx-runtime': require('react/jsx-runtime'),
    'react-native': {
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, StyleSheet: { create: value => value },
      ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', View: 'View',
    },
    '@expo/vector-icons': { Ionicons: 'Ionicons' }, '@/components/home-action': { HomeAction: 'HomeAction' },
    '@/components/home-feed': { FeedPortrait: 'Portrait' }, '@/components/error-banner': { ErrorBanner: 'ErrorBanner' },
    '@/hooks/use-screen-active': { useScreenActive: () => true }, '@/lib/home': { isEventFinished: () => true },
    '@/lib/tournament-draw': parser, '@/lib/event-match-updates': model, '@/theme/tokens': { lightBrand },
  };
  const { EventMatchUpdates } = load('src/components/events/event-match-updates.tsx', {
    ...dependencies, './division-picker': load('src/components/events/division-picker.tsx', dependencies),
  });
  let screen;
  try {
    await act(async () => {
      screen = create(React.createElement(EventMatchUpdates, { event, directory: [], mode: 'matches', onView() {} }));
    });
    assert.deepEqual(calls.filter(([kind]) => kind === 'draw').map(call => call[3]), ['1', '2', '3']);
    const actions = label => screen.root.findAllByType('HomeAction').filter(item => item.props.label === label);
    const filter = label => screen.root.findAllByType('Pressable').find(item => item.findAllByType('Text').some(text => text.props.children === label));
    const texts = label => screen.root.findAllByType('Text').filter(item => item.props.children === label);
    const divisionPicker = () => screen.root.findAllByType('Pressable')
      .find(item => item.props.accessibilityLabel?.startsWith('Division, '));
    const search = value => act(async () => screen.root.findByType('TextInput').props.onChangeText(value));
    assert.deepEqual(screen.root.findAllByType('Pressable').slice(0, 3).map(item => item.findByType('Text').props.children), ['Results', 'Upcoming', 'All']);
    assert.equal(filter('Results').props.accessibilityState.selected, true);
    assert.equal(texts('Final score').length, 3);
    assert.equal(texts('Renée Botha').length, 0);
    assert.equal(screen.root.findAllByType('Text').filter(item => item.props.accessibilityLabel === 'Set 1, 6').length, 3);
    assert.equal(texts('Winner').length, 3);
    const winnerLabel = texts('Winner')[0];
    assert.equal(winnerLabel.props.style.color, lightBrand.padel);
    assert.ok(winnerLabel.parent.parent.props.style.some(style => style?.backgroundColor === lightBrand.premium));
    assert.equal(texts('RankedIn').length, 0);
    assert.equal(actions('View result').length, 0);
    assert.equal(actions('View match').length, 0);
    await act(async () => filter('Upcoming').props.onPress());
    assert.equal(texts('Final score').length, 0);
    assert.equal(texts('Winner').length, 0);
    assert.equal(texts('Renée Botha').length, 1);
    assert.equal(texts('Gayle Court 4').length, 1);
    await act(async () => filter('Results').props.onPress());
    assert.equal(texts('Final score').length, 3);
    assert.equal(texts('Renée Botha').length, 0);
    assert.equal(divisionPicker().props.accessibilityLabel, 'Division, All divisions');
    assert.equal(divisionPicker().props.accessibilityState.expanded, false);
    assert.equal(filter('Division 3'), undefined);
    await act(async () => divisionPicker().props.onPress());
    assert.equal(divisionPicker().props.accessibilityState.expanded, true);
    assert.equal(screen.root.findAllByType('Pressable').find(item =>
      item.props.accessibilityState?.selected && item !== divisionPicker()
      && item.findAllByType('Text').some(label => label.props.children === 'All divisions')
    ).props.accessibilityState.selected, true);
    await act(async () => filter('Division 3').props.onPress());
    assert.equal(divisionPicker().props.accessibilityLabel, 'Division, Division 3');
    assert.equal(divisionPicker().props.accessibilityState.expanded, false);
    assert.equal(texts('Final score').length, 1);
    assert.equal(texts('Winner')[0].parent.findAllByType('Text').some(item => item.props.children === 'B'), true);
    await act(async () => filter('All').props.onPress());
    await search('RENEE Taylor, court 4');
    assert.equal(texts('Renée Botha').length, 1);
    assert.equal(texts('Final score').length, 0);
    await search('unknown player');
    assert.equal(texts('No matches found').length, 1);
    const clear = screen.root.findAllByType('Pressable').find(item => item.props.accessibilityLabel === 'Clear match search');
    await act(async () => clear.props.onPress());
    assert.equal(texts('Final score').length, 1);
    assert.equal(texts('Renée Botha').length, 1);
    await act(async () => divisionPicker().props.onPress());
    const allDivisions = screen.root.findAllByType('Pressable').find(item =>
      item !== divisionPicker() && item.findAllByType('Text').some(label => label.props.children === 'All divisions'));
    await act(async () => allDivisions.props.onPress());
    assert.equal(divisionPicker().props.accessibilityLabel, 'Division, All divisions');
    assert.equal(texts('Final score').length, 3);
    assert.equal(texts('Renée Botha').length, 1);
    assert.deepEqual(calls.filter(([kind]) => kind === 'draw').map(call => call[3]), ['1', '2', '3']);

    await act(async () => screen.update(React.createElement(EventMatchUpdates, {
      key: 'linked-result', event, directory: [], mode: 'matches', target: { matchId: '3', source: 'rankedin' }, onView() {},
    })));
    assert.equal(texts('Final score').length, 3);
    assert.equal(texts('Winner')[0].parent.findAllByType('Text').some(item => item.props.children === 'B'), true);
  } finally {
    if (screen) await act(async () => screen.unmount());
  }
});
