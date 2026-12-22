const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),React=require('react'),{create,act}=require('react-test-renderer');global.IS_REACT_ACT_ENVIRONMENT=true;
function load(file,deps={}){const m={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{module:m,exports:m.exports,require:id=>id==='react'?React:id==='react/jsx-runtime'?require(id):deps[id]||{},__DEV__:false,console,Date,Intl,atob,Promise,Map,Set});return m.exports;}
const settle=async()=>{for(let i=0;i<4;i++)await new Promise(r=>setTimeout(r,0));};
const bannerTheme = load('src/theme/tokens.ts');

test('the blocking profile prompt supports cancel, failed logout and retry without editing the account', async () => {
  const alerts = [], routes = [], attempts = [];
  const native = {
    Alert: { alert: (title, message, buttons) => alerts.push({ title, message, buttons }) },
    StyleSheet: { create: styles => styles },
    Modal: 'Modal', ScrollView: 'ScrollView', Pressable: 'Pressable', Text: 'Text', View: 'View',
  };
  const logout = load('src/hooks/use-logout.ts', {
    'react-native': native,
    'expo-router': { useRouter: () => ({ replace: path => routes.push(path) }) },
    '@/lib/auth': { signOut: () => new Promise((resolve, reject) => attempts.push({ resolve, reject })) },
  });
  const { ProfileCompletionPrompt } = load('src/components/home-reminders.tsx', {
    'react-native': native, '@expo/vector-icons': { Ionicons: 'Icon' },
    '@/theme/tokens': bannerTheme, '@/components/pressable-scale': { PressableScale: 'Pressable' },
    '@/hooks/use-logout': logout,
  });
  let renderer, edits = 0;
  const button = label => renderer.root.findByProps({ accessibilityRole: 'button', accessibilityLabel: label });
  const confirm = () => alerts.at(-1).buttons.find(b => b.text === 'Log out').onPress();
  try {
    await act(async () => {
      renderer = create(React.createElement(ProfileCompletionPrompt, { onEdit: () => edits++ }));
    });
    button('Log out').props.onPress();
    const cancel = alerts.at(-1).buttons.find(b => b.style === 'cancel');
    assert.equal(cancel.text, 'Cancel');
    cancel.onPress?.();
    assert.equal(attempts.length, 0);
    assert.equal(renderer.root.findByType('Modal').props.visible, true);

    button('Log out').props.onPress();
    await act(async () => confirm());
    assert.equal(button('Logging out…').props.disabled, true);
    assert.equal(button('Complete profile').props.disabled, true);
    await act(async () => attempts[0].reject(new Error('offline')));
    assert.equal(alerts.at(-1).title, 'Could not log out');
    assert.deepEqual(routes, []);
    assert.equal(button('Log out').props.disabled, false);
    assert.equal(button('Complete profile').props.disabled, false);
    button('Log out').props.onPress();
    await act(async () => confirm());
    assert.deepEqual(routes, []);
    await act(async () => attempts[1].resolve());
    assert.deepEqual(routes, ['/(auth)/sign-in']);
    assert.equal(edits, 0);
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

function updateBannerFixture(state, calls) {
  const native = {
    AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
    AccessibilityInfo: { announceForAccessibility() {} },
    Platform: { OS: 'ios' },
    StyleSheet: { create: styles => styles },
    Pressable: 'Pressable', Text: 'Text', View: 'View',
  };
  const animation = { duration: () => animation, reduceMotion: () => animation };
  return load('src/components/home-update-banner.tsx', {
    'react-native': native,
    'react-native-reanimated': {
      __esModule: true, default: { View: 'AnimatedView' },
      FadeInDown: animation, FadeOutUp: animation, ReduceMotion: { System: 'system' },
    },
    'expo-router': { useIsFocused: () => true },
    'expo-updates': {
      isEnabled: true,
      useUpdates: () => state,
      async checkForUpdateAsync() { calls.push('check'); return { isAvailable: true }; },
      async fetchUpdateAsync() { calls.push('download'); },
      async reloadAsync() { calls.push('restart'); throw new Error('Simulated restart failure'); },
    },
    '@expo/vector-icons': { Ionicons: 'Icon' },
    '@/theme/tokens': bannerTheme,
  });
}

test('Home waits for a downloaded Expo update and Later dismisses only that update', async () => {
  const state = { isStartupProcedureRunning: true, isUpdatePending: false };
  const calls = [];
  const { HomeUpdateBanner, UpdateReadyBanner } = updateBannerFixture(state, calls);
  const screen = () => React.createElement(HomeUpdateBanner, { visible: true, top: 67 });
  let renderer;
  try {
    await act(async () => { renderer = create(screen()); });
    assert.deepEqual(calls, []);
    await act(async () => { state.isStartupProcedureRunning = false; renderer.update(screen()); });
    assert.deepEqual(calls, ['check', 'download']);
    assert.equal(renderer.root.findAllByType(UpdateReadyBanner).length, 0);
    await act(async () => {
      state.isUpdatePending = true;
      state.downloadedUpdate = { updateId: 'first' };
      renderer.update(screen());
    });
    const { style } = renderer.root.findByProps({ pointerEvents: 'box-none' }).props;
    assert.equal(style[0].position, 'absolute');
    assert.equal(style[1].top, 67);
    await act(async () => renderer.root.findByType(UpdateReadyBanner).props.onLater());
    assert.equal(renderer.root.findAllByType(UpdateReadyBanner).length, 0);
    await act(async () => { state.downloadedUpdate = { updateId: 'second' }; renderer.update(screen()); });
    assert.equal(renderer.root.findAllByType(UpdateReadyBanner).length, 1);
    assert.deepEqual(calls, ['check', 'download']);
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

test('Home restarts only on request and allows retry after a restart error', async () => {
  const state = { isUpdatePending: true, downloadedUpdate: { updateId: 'first' } };
  const calls = [];
  const { HomeUpdateBanner, UpdateReadyBanner } = updateBannerFixture(state, calls);
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(HomeUpdateBanner, { visible: true, top: 67 })); });
    const banner = () => renderer.root.findByType(UpdateReadyBanner);
    const action = renderer.root.findByProps({ onPress: banner().props.onRestart });
    const actionStyles = Object.assign({}, ...action.props.style({ pressed: false }));
    const label = renderer.root.findByProps({ children: 'Restart now' });
    assert.equal(actionStyles.backgroundColor, bannerTheme.lightBrand.elevated);
    assert.equal(label.props.style.color, bannerTheme.lightBrand.messagingAction);
    assert.deepEqual(calls, []);
    await act(async () => { banner().props.onRestart(); banner().props.onRestart(); await settle(); });
    assert.equal(banner().props.error, true);
    assert.deepEqual(calls, ['restart']);
    await act(async () => { banner().props.onRestart(); await settle(); });
    assert.deepEqual(calls, ['restart', 'restart']);
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

const profile=load('src/lib/profile-completion.ts', { './registration': load('src/lib/registration.ts') });
const token=(id,extra='')=>'header.'+Buffer.from(JSON.stringify({session_id:id,extra})).toString('base64url')+'.signature';
const session=(id,user='first',extra='')=>({user:{id:user},access_token:token(id,extra)});
function fixture(){let current=session('login-1'),callback,saved=null,holds=false;const reads=[];const storage={getItem:async()=>holds?new Promise(resolve=>reads.push(resolve)):saved,setItem:async(_key,value)=>{saved=value;}};const supabase={auth:{getSession:async()=>({data:{session:current}}),onAuthStateChange(fn){callback=fn;return {data:{subscription:{unsubscribe(){}}}}}}};const hook=load('src/hooks/use-home-banner-dismissal.ts',{'@react-native-async-storage/async-storage':{__esModule:true,default:storage},'@/lib/supabase':{supabase}});let value;function Screen(){value=hook.useHomeBannerDismissal();return null;}return {hook,Screen,get:()=>value,saved:()=>saved,change(next,event='SIGNED_IN'){current=next;callback(event,next);},hold(){holds=true;},reads};}
test('completion prompts for blank or legacy player details until all three are saved', () => {
  const complete = { name: 'Example Player', region: 'Gauteng', nationality: 'South Africa', gender: 'Female', category: 'Open', home_club: 'Club', racket_brand: 'Brand', contact_number: '+27 82 000 0000', court_side: 'either', playing_hand: 'right', bio: 'Padel player' };
  const privateDetails = { birthDate: true, playtomic: true, identity: true };
  const missing = player => Array.from(profile.missingProfileFields(player, privateDetails));
  const incomplete = { ...complete, region: null, nationality: '  ', gender: ' PREFER  NOT TO SAY ' };
  assert.deepEqual(missing(incomplete), ['Region', 'Nationality', 'Gender']);
  assert.deepEqual(missing({ ...incomplete, region: 'Gauteng' }), ['Nationality', 'Gender']);
  assert.deepEqual(missing({ ...complete, region: 'Prefer not to say' }), ['Region']);
  assert.deepEqual(missing({ ...complete, gender: undefined }), ['Gender']);
  assert.deepEqual(missing(complete), []);
  for (const category of [null, '', 'Unranked', "Men's Juniors", '35+', 'Unknown']) {
    assert.deepEqual(missing({ ...complete, category }), ['Playing level']);
  }
  for (const category of ['Beginner', 'Intermediate', 'Advanced', 'Open', "Men's Intermediate", 'Ladies Open (Pro/Elite)']) {
    assert.deepEqual(missing({ ...complete, category }), []);
  }
  assert.deepEqual(missing(null), []);
  assert.deepEqual(Array.from(profile.missingProfileFields(complete, { birthDate: false, playtomic: false, identity: false })), ['Date of birth', 'ID or passport number', 'Playtomic details']);
  assert.deepEqual(Array.from(profile.missingProfileFields(complete)), []);
});
test('action dismissal survives token refresh and route remount, then resets on a new login',async()=>{const f=fixture();let r;try{await act(async()=>{r=create(React.createElement(f.Screen));await settle();});assert.equal(f.get().hidden,false);await act(async()=>{f.get().dismiss();await settle();});assert.equal(f.get().hidden,true);assert.equal(f.saved(),'first:login-1');assert(!f.saved().includes('signature'));await act(async()=>{f.change(session('login-1','first','new token'),'TOKEN_REFRESHED');await settle();});assert.equal(f.get().hidden,true);await act(async()=>r.unmount());await act(async()=>{r=create(React.createElement(f.Screen));await settle();});assert.equal(f.get().hidden,true);await act(async()=>{f.change(null,'SIGNED_OUT');f.change(session('login-2'));await settle();});assert.equal(f.get().hidden,false);}finally{if(r)await act(async()=>r.unmount());}});
test('a delayed preference from the previous login cannot hide the next account banner',async()=>{const f=fixture();f.hold();let r;try{await act(async()=>{r=create(React.createElement(f.Screen));await settle();});await act(async()=>{f.change(session('login-b','second'));await settle();});await act(async()=>{f.reads[1](null);await settle();});assert.equal(f.get().hidden,false);await act(async()=>{f.reads[0]('first:login-1');await settle();});assert.equal(f.get().hidden,false);}finally{if(r)await act(async()=>r.unmount());}});
test('X only dismisses the action banner; profile reminder independently opens Edit profile',async()=>{const native={Pressable:'Pressable',View:'View',Text:'Text',StyleSheet:{create:x=>x}};const c=load('src/components/home-reminders.tsx',{'react-native':native,'@expo/vector-icons':{Ionicons:'Icon'},'@/theme/tokens':{lightBrand:{}}});let reviews=0,dismissed=0,edited=0,r;try{await act(async()=>{r=create(React.createElement('Root',null,React.createElement(c.HomeActionBanner,{actions:[{title:'Complete payment',subtitle:'Example event'}],onReview:()=>reviews++,onDismiss:()=>dismissed++}),React.createElement(c.ProfileCompletionBanner,{missing:['Region','Date of birth'],onEdit:()=>edited++})));});r.root.findByProps({accessibilityLabel:'Dismiss action banner until next sign in'}).props.onPress();assert.equal(dismissed,1);assert.equal(reviews,0);const reminder=r.root.findAllByType('Pressable').find(n=>n.props.accessibilityLabel?.startsWith('Your profile is incomplete'));reminder.props.onPress();assert.equal(edited,1);assert.equal(r.root.findAllByProps({accessibilityLabel:'Dismiss action banner until next sign in'}).length,1);}finally{if(r)await act(async()=>r.unmount());}});

test('each incomplete-profile Review action dismisses Notifications and opens the profile editor directly', async () => {
  const actions = ['Region', 'Racket brand'].map(title => ({ key: title, kind: 'profile', title: `${title} missing`, detail: 'Complete your profile', path: '/edit-profile' }));
  const group = { key: 'account', title: 'My account', actions, notifications: [], eventId: null };
  const calls = [], native = Object.fromEntries(['ActivityIndicator', 'Pressable', 'RefreshControl', 'Text', 'View'].map(name => [name, name]));
  native.StyleSheet = { create: value => value };
  native.FlatList = ({ data, renderItem, ListHeaderComponent }) => React.createElement('List', null, ListHeaderComponent, ...data.map(item => renderItem({ item })));
  const screen = load('src/app/notifications.tsx', {
    'react-native': native, 'expo-router': { useRouter: () => ({ canDismiss: () => true, dismiss: () => calls.push('dismiss'), push: path => calls.push(path) }) },
    'expo-symbols': { SymbolView: 'Symbol' }, '@/theme/tokens': { lightBrand: {} },
    '@/components/help-inbox-provider': { useHelpInbox: () => ({ unread: 0 }) }, '@/components/home-action': { HomeAction: 'Action' },
    '@/components/native-segmented-control': { NativeSegmentedControl: 'Segment' }, '@/components/error-banner': { ErrorBanner: 'Error' },
    '@/hooks/use-notification-centre': { useNotificationCentre: () => ({ ownerKey: 'owner', actions, notifications: [], events: [] }) },
    '@/lib/notification-centre': { groupNotifications: () => [group] },
  });
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(screen.default)); });
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'My account. 2 actions needed. Expand' }).props.onPress());
    const reviews = renderer.root.findAllByProps({ label: 'Review' });
    assert.equal(reviews.length, 2);
    reviews.forEach(button => button.props.onPress());
    assert.deepEqual(calls, ['dismiss', '/edit-profile', 'dismiss', '/edit-profile']);
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});
