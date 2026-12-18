const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, modules = {}) {
  const mod = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { module: mod, exports: mod.exports, require: name => modules[name] ?? {}, console });
  return mod.exports;
}

const registration = load('src/lib/registration.ts');
const profileCompletion = load('src/lib/profile-completion.ts', { './registration': registration });
const preferences = load('src/lib/player-preferences.ts');
const sponsors = load('src/lib/sponsors.ts');
const saId = load('src/lib/south-african-id.ts');
const idLabel = 'ID or passport number';
const leapDayId = '0002290000088';
const previousCenturyId = '9912310000085';
// Exercise the screen's actual controls and profile payload without creating live accounts.
async function screen({ os = 'ios', saved = null, edit = false, playerOverrides = {}, identity = '', birthDate = '2000-02-29', email = 'player@example.com', profileSaveError = null, params = {}, metadata = {} } = {}) {
  const hooks = [], effects = [], paths = [], requests = [], updates = [], drafts = [], authActions = [], cleared = [];
  let cursor = 0;
  const react = {
    useState(initial) {
      const slot = cursor++;
      hooks[slot] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [hooks[slot].value, next => {
        hooks[slot].value = typeof next === 'function' ? next(hooks[slot].value) : next;
      }];
    },
    useRef(initial) { return hooks[cursor++] ??= { current: initial }; },
    useCallback: fn => fn,
    useMemo: fn => fn(),
    useEffect(fn) {
      const slot = cursor++;
      if (!hooks[slot]) { hooks[slot] = {}; effects.push(fn); }
    },
  };
  const supabase = {
    auth: { getUser: async () => ({ data: { user: { id: 'onboarding-account', email, user_metadata: metadata } } }) },
    rpc: async (name, payload) => {
      requests.push([name, payload]);
      if (name === 'own_player_identity') return { data: { idNumber: identity }, error: null };
      if (name === 'create_player_profile_with_details' && profileSaveError) return { error: profileSaveError };
      return { error: null, data: name === 'get_player_profile_details' ? (birthDate ? { date_of_birth: birthDate, playtomic_level: 3.25,playtomic_proof_path:'1/a.jpg' } : null) : ['save_player_profile_details_v3', 'save_player_profile_details_v4'].includes(name) ? payload.p_details : 42 };
    },
  };
  const profileDetails = load('src/lib/profile-details.ts', { './supabase': { supabase } });
  const profile = load('src/lib/profile.ts', {
    './profile-details': profileDetails,
    './supabase': { supabase },
    '@/lib/player-preferences': preferences,
    '@/lib/welcome-email': { queueWelcomeEmail: async () => {} },
    './signup-source': { resolveSignupSource: () => 'mobile', collectSignupDevice: () => os },
  });
  const player = {
    id: 42, name: 'Test Player', contact_number: null, region: null,
    category: "Men's Intermediate", club_id: 'club-1', home_club: 'Test Club',
    bio: 'I enjoy padel.', racket_brand: 'Adidas', ...playerOverrides,
  };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { KeyboardAvoidingView: 'KeyboardAvoidingView', ScrollView: 'ScrollView', Platform: { OS: os }, useWindowDimensions: () => ({ width: 400, fontScale: 1 }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    'expo-router': {
      useRouter: () => ({ push: path => paths.push(path), replace: path => paths.push(path), canGoBack: () => true, back: () => paths.push('back') }),
      useLocalSearchParams: () => params,
      useFocusEffect: fn => react.useEffect(fn),
    },
    '@/components/field-colors': { FieldColors: { Provider: 'Provider' }, profileColors: {} },
    '@/theme/tokens': { lightBrand: {} },
    '@/hooks/use-reduced-motion': { useReducedMotion: () => true },
    '@/lib/registration': registration,
    '@/lib/profile-completion': profileCompletion,
    '@/lib/player-hub': load('src/lib/player-hub.ts'),
    '@/lib/player-preferences': preferences,
    '@/lib/sponsors': sponsors,
    '@/lib/supabase': { supabase },
    '@/lib/auth': { signOut: async () => authActions.push('signed out') },
    '@/lib/analytics': { trackEvent: async () => {} },
    '@/lib/profile-details': profileDetails,
    '@/lib/south-african-id': saId,
    '@/lib/home-feed-cache': { homeFeedCache: { invalidate() {} } },
    '@/lib/players': { isPlayerTeam: () => false, playerTeamNames: {} },
    '@/lib/profile': {
      ...profile,
      fetchClubs: async () => [{ id: 'club-1', name: 'Test Club' }],
      loadProfileDraft: async () => saved,
      saveProfileDraft: async draft => drafts.push(draft),
      clearProfileDraft: async email => cleared.push(email),
      fetchProfileBundle: async () => ({ player }),
      updatePlayerDetails: async (id, data) => updates.push({ id, ...data }),
    },
  };
  const component = load(edit ? 'src/app/edit-profile.tsx' : 'src/app/(auth)/complete-profile.tsx', modules).default;
  function render() { cursor = 0; return component(); }
  function find(tree, predicate) {
    if (!tree || typeof tree !== 'object') return null;
    if (predicate(tree.props ?? {}, tree.type)) return tree;
    for (const child of [tree.props?.children].flat(Infinity)) {
      const match = find(child, predicate);
      if (match) return match;
    }
    return null;
  }
  function field(label) {
    const node = find(render(), props => props.label === label);
    assert.ok(node, `Missing field: ${label}`);
    return node.props;
  }
  function change(label, value) {
    const props = field(label);
    (props.onChangeText ?? props.onChange)(value);
  }
  async function press(label) {
    const node = find(render(), props => props.accessibilityLabel === label || (
      props.accessibilityRole === 'button' && props.children?.props?.children === label
    ));
    assert.ok(node, `Missing control: ${label}`);
    assert.ok(!node.props.disabled, `Disabled control: ${label}`);
    await node.props.onPress();
    await new Promise(resolve => setImmediate(resolve));
  }
  render();
  effects.splice(0).forEach(fn => fn());
  await new Promise(resolve => setImmediate(resolve));
  return { render, find, field, change, press, paths, requests, updates, drafts, authActions, cleared };
}

for (const os of ['ios', 'android']) {
  test(`${os}: consent shares the keyboard-aware footer with Continue`, async () => {
    const h = await screen({ os });
    const avoidance = h.find(h.render(), (_props, type) => type === 'KeyboardAvoidingView');
    assert.equal(avoidance.props.behavior, os === 'ios' ? 'padding' : 'height');
    const fields = h.find(avoidance, (_props, type) => type === 'ScrollView');
    const hasCheckbox = props => props.accessibilityRole === 'checkbox';
    assert.ok(h.find(avoidance, hasCheckbox));
    assert.equal(h.find(fields, hasCheckbox), null);
    assert.equal(h.find(fields, props => props.accessibilityLabel === 'Continue'), null);
    assert.ok(h.find(avoidance, props => props.accessibilityLabel === 'Continue'));
  });

  test(`${os}: signup saves only the basic details and opens Home in one step`, async () => {
    const h = await screen({ os });
    for (const label of ['ID / passport', 'Gender', 'Nationality', 'Region', 'Category', 'Home club', 'Playtomic Level (required)']) {
      assert.equal(h.find(h.render(), props => props.label?.startsWith(label)), null, label);
    }
    assert.equal(h.field(idLabel).value, '');
    h.change('First name', 'éloïse');
    h.change('Surname', "d'Arcy");
    h.change(idLabel, '  P000001  ');
    h.change('Date of birth', '20000229');
    h.change('Mobile number', ' 0123456789 ');
    assert.equal(h.field('First name').value, 'Éloïse');
    assert.equal(h.field('Surname').value, "D'Arcy");
    assert.equal(h.field('Age').editable, false);
    assert.ok(Number(h.field('Age').value) > 0);
    await h.press('I agree to the Terms and Privacy Policy');
    await h.press('Continue');
    assert.deepEqual(h.paths, ['/(tabs)']);
    const [name, payload] = h.requests[0];
    assert.equal(name, 'create_player_profile_with_details');
    assert.equal(payload.p_date_of_birth, '2000-02-29');
    assert.deepEqual({ ...payload.p_profile }, {
      p_name: "Éloïse D'Arcy", p_email: 'player@example.com', p_contact: '0123456789', p_id_number: 'P000001',
    });
  });
}

test('South African ID decoding checks the full number, checksum, date and century', () => {
  const today = '2026-12-11';
  assert.equal(saId.birthDateFromSouthAfricanId('000229 0000-088', today), '2000-02-29');
  assert.equal(saId.birthDateFromSouthAfricanId(previousCenturyId, today), '1999-12-31');
  assert.equal(saId.birthDateFromSouthAfricanId('2612110000080', today), '2026-12-11');
  assert.equal(saId.birthDateFromSouthAfricanId('2612120000088', today), '1926-12-12');
  for (const value of ['', 'AB12345678', '000229', '0002290000089', '0102290000086']) {
    assert.equal(saId.birthDateFromSouthAfricanId(value, today), null);
  }
});

test('signup saves the birthdate and ID together and updates the suggestion when the ID changes', async () => {
  const saved = {
    firstName: 'Test', lastName: 'Player', contactNumber: '+27 82 000 0000', accepted: true,
    idNumber: leapDayId,
  };
  const h = await screen({ saved });
  assert.equal(h.field('Date of birth').value, '2000-02-29');
  h.change(idLabel, 'AB12345678');
  assert.equal(h.field('Date of birth').value, '');
  h.change(idLabel, previousCenturyId);
  assert.equal(h.field('Date of birth').value, '1999-12-31');
  await h.press('Continue');
  assert.equal(h.requests[0][1].p_profile.p_id_number, previousCenturyId);
  assert.equal(h.requests[0][1].p_date_of_birth, '1999-12-31');
  assert.deepEqual(h.cleared, ['player@example.com']);
});

test('a manually entered birthdate takes precedence and survives saving a draft', async () => {
  const h = await screen({ saved: { idNumber: leapDayId } });
  h.change('Date of birth', '20000228');
  h.change(idLabel, previousCenturyId);
  assert.equal(h.field('Date of birth').value, '2000-02-28');
  await h.press('Save and exit');
  const resumed = await screen({ saved: h.drafts[0] });
  assert.equal(resumed.field('Date of birth').value, '2000-02-28');
  assert.equal(resumed.field(idLabel).value, previousCenturyId);
});

test('birth date formats during entry, backspace and draft restore', async () => {
  const label = 'Date of birth';
  const h = await screen({ saved: { dateOfBirth: '200002' } });
  assert.equal(h.field(label).keyboardType, 'number-pad');
  assert.equal(h.field(label).value, '2000-02');
  for (const [input, expected] of [
    ['2000-022', '2000-02-2'],
    ['2000-02-', '2000-02'],
    ['2000-0', '2000-0'],
    ['2000-', '2000'],
    ['', ''],
    ['20000229', '2000-02-29'],
  ]) {
    h.change(label, input);
    assert.equal(h.field(label).value, expected);
  }
});

test('a relay profile conflict offers recovery without creating another profile', async () => {
  const h = await screen({
    email: 'example@privaterelay.appleid.com',
    saved: {
      firstName: 'Test', lastName: 'Player', dateOfBirth: '2000-02-29', contactNumber: '+27 82 000 0000', idNumber: 'P000001', playtomicNoProfile: true,
      category: "Men's Intermediate", clubId: 'club-1', bio: 'I enjoy padel.', racketBrand: 'Adidas', accepted: true,
    },
    profileSaveError: { code: 'P0001', message: 'Use your existing 4M Padel sign-in or contact support for help setting up your profile.' },
  });
  await h.press('Continue');
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.paths, []);
  await h.press('Remove this unfinished Apple sign-in so you can link Apple to an existing profile');
  assert.equal(h.paths[0].pathname, '/delete-account');
  assert.equal(h.paths[0].params.accountId, 'onboarding-account');
  assert.deepEqual(h.authActions, []);
  await h.press('Use existing sign-in');
  assert.equal(h.paths[1].pathname, '/(auth)/sign-in');
  assert.equal(h.paths[1].params.intent, 'existing-profile');
  assert.deepEqual(h.authActions, ['signed out']);
  assert.equal(h.drafts.at(-1).bio, 'I enjoy padel.');
});

test('required basics and terms validate before any signup write', async () => {
  const h = await screen();
  await h.press('Continue');
  assert.equal(h.field('First name').error, 'Enter your first name.');
  assert.equal(h.field('Surname').error, 'Enter your surname.');
  assert.equal(h.field('Mobile number').error, 'Enter your mobile number.');
  assert.ok(h.find(h.render(), props => props.children === 'Accept the Terms and Privacy Policy to continue.'));
  assert.deepEqual(h.requests, []);
});

test('Apple and Google names prefill the basic form opened from the Home prompt', async () => {
  const h = await screen({ params: { after: 'profile' }, metadata: { given_name: 'alex', family_name: 'player' } });
  assert.equal(h.field('First name').value, 'Alex');
  assert.equal(h.field('Surname').value, 'Player');
  h.change(idLabel, 'P000001');
  h.change('Date of birth', '2000-01-01');
  h.change('Mobile number', '+27 82 000 0000');
  await h.press('I agree to the Terms and Privacy Policy');
  await h.press('Continue');
  assert.equal(h.paths[0].pathname, '/edit-profile');
  assert.equal(h.paths[0].params.complete, '1');
});

test('registering from an older draft leaves deferred details for Edit profile', async () => {
  const saved = {
    firstName: 'Test', lastName: 'Player', dateOfBirth: '2000-02-29', contactNumber: '+27 82 000 0000', accepted: true,
    idNumber: 'ID123', gender: 'Female', nationality: 'South Africa', region: 'Gauteng', courtSide: 'left', playingHand: 'right',
  };
  const h = await screen({ saved });
  await h.press('Continue');
  assert.deepEqual(h.cleared, []);
  assert.deepEqual(Object.keys(h.requests[0][1].p_profile).sort(), ['p_contact', 'p_email', 'p_id_number', 'p_name']);
  assert.equal(h.requests[0][1].p_profile.p_id_number, 'ID123');
  const edit = await screen({ edit: true, saved });
  assert.equal(edit.field('ID / passport number').value, 'ID123');
  assert.equal(edit.field('Gender').value, 'Female');
  assert.equal(edit.field('Nationality').value, 'South Africa');
  assert.equal(edit.field('Region').value, 'Gauteng');
  assert.equal(edit.field('Court side').value, 'left');
  assert.equal(edit.field('Playing hand').value, 'right');
  await edit.press('Save changes');
  assert.ok(edit.requests.some(([name]) => name === 'update_own_player_id_number'));
  assert.deepEqual(edit.cleared, ['player@example.com']);
});

test('Edit profile normalises legacy placeholder values to blank choices', async () => {
  const placeholder = { gender: 'Prefer not to say', nationality: ' prefer  not to say ', region: ' PREFER NOT TO SAY' };
  const h = await screen({ edit: true, playerOverrides: placeholder });
  for (const label of ['Gender', 'Nationality', 'Region']) {
    const field = h.field(label);
    assert.equal(field.value, '');
    assert.ok(field.options.every(option => option.value !== '' && option.label !== 'Prefer not to say'));
  }
});

test('editing another profile detail does not require a mobile number or region', async () => {
  const h = await screen({ edit: true });
  h.change('About your game', 'Updated padel bio.');
  await h.press('Save changes');
  assert.equal(h.updates.length, 1);
  assert.equal(h.updates[0].contact_number, null);
  assert.equal(h.updates[0].region, null);
  assert.equal(h.updates[0].bio, 'Updated padel bio.');
  assert.deepEqual(h.paths, ['back']);
});

test('required profile completion saves only once the remaining fields are filled', async () => {
  const h = await screen({ edit: true, params: { complete: '1' }, playerOverrides: {
    gender: 'Male', nationality: 'South Africa', contact_number: '071 234 5678',
    court_side: 'left', playing_hand: 'right',
  } });
  h.change('ID / passport number', 'TEST-PASSPORT');
  await h.press('Complete profile');
  assert.equal(h.updates.length, 0);
  assert.equal(h.requests.some(([name]) => name === 'update_own_player_id_number'), false);
  assert.deepEqual(h.paths, []);
  h.change('Region', 'Gauteng');
  await h.press('Complete profile');
  assert.equal(h.updates[0].region, 'Gauteng');
  assert.deepEqual(h.paths, ['back']);
});


test('date of birth is required at signup and future dates cannot advance', async () => {
  const h = await screen();
  h.change('First name', 'Test');
  h.change('Surname', 'Player');
  await h.press('Continue');
  assert.equal(h.field(idLabel).error, 'Enter your ID or passport number.');
  assert.equal(h.field('Date of birth').error, 'Enter your date of birth.');
  h.change('Date of birth', '2999-01-01');
  await h.press('Continue');
  assert.match(h.field('Date of birth').error, /in the past/);
  assert.equal(h.drafts.length, 0);
});

test('an existing player can save public profile details before adding a birth date', async () => {
  const h = await screen({ edit: true, birthDate: '' });
  h.change('About your game', 'New bio');
  await h.press('Save changes');
  assert.equal(h.field('Date of birth (YYYY-MM-DD)').error, undefined);
  assert.equal(h.updates.length, 1);
  assert.equal(h.updates[0].bio, 'New bio');
  assert.equal(h.requests.some(([name]) => name === 'save_player_profile_details_v4'), false);
});

test('a Playtomic level saves with its required screenshot', async () => {
  const h = await screen({ edit: true });
  h.change('Playtomic Level (required)', '0');
  await h.press('Save changes');
  assert.equal(h.field('Playtomic Level (required)').error, undefined);
  assert.equal(h.updates.length, 1);
  assert.equal(h.requests.find(([name]) => name === 'save_player_profile_details_v4')[1].p_details.playtomic_proof_path, '1/a.jpg');
});

test('profile age is read-only and recalculates immediately when the birth date changes', async () => {
  const h = await screen({ edit: true });
  h.change('Date of birth (YYYY-MM-DD)', '2000-01-01');
  const older = Number(h.field('Age (calculated)').value);
  assert.equal(h.field('Age (calculated)').editable, false);
  h.change('Date of birth (YYYY-MM-DD)', '20100101');
  assert.equal(h.field('Date of birth (YYYY-MM-DD)').value, '2010-01-01');
  assert.equal(Number(h.field('Age (calculated)').value), older - 10);
  h.change('Date of birth (YYYY-MM-DD)', '');
  assert.equal(h.field('Age (calculated)').value, '');
});


test('existing players must enter a Playtomic level before saving', async () => {
  const h = await screen({ edit: true });
  h.change('Playtomic Level (required)', '');
  await h.press('Save changes');
  assert.equal(h.field('Playtomic Level (required)').error, 'Enter your Playtomic level.');
  assert.equal(h.updates.length, 0);
});

test('no-profile confirmation allows saving unknown level without screenshot',async()=>{
 const h=await screen({edit:true});
 h.find(h.render(),p=>typeof p.onNoProfileChange==='function').props.onNoProfileChange(true);
 await h.press('Save changes');
 const data=h.requests.find(([name])=>name==='save_player_profile_details_v4')[1].p_details;
 assert.equal(data.playtomic_no_profile,true);assert.equal(data.playtomic_level,null);assert.equal(data.playtomic_proof_path,null);
});
test('removing required screenshot prevents saving until no-profile confirmation or replacement',async()=>{
 const h=await screen({edit:true});
 h.find(h.render(),p=>typeof p.onLevelDetected==='function').props.onChange('');
 await h.press('Save changes');assert.equal(h.updates.length,0);
 assert.match(h.field('Playtomic Level (required)').error,/Upload a screenshot/);
});

test('existing profile suggests a date from a saved or corrected ID until the player edits the date', async () => {
  const date = 'Date of birth (YYYY-MM-DD)', id = 'ID / passport number';
  const h = await screen({ edit: true, birthDate: '', identity: leapDayId });
  assert.equal(h.field(date).value, '2000-02-29');
  h.change(id, 'P1234567');
  assert.equal(h.field(date).value, '');
  h.change(id, previousCenturyId);
  assert.equal(h.field(date).value, '1999-12-31');
  h.change(date, '19870405');
  h.change(id, leapDayId);
  assert.equal(h.field(date).value, '1987-04-05');
  assert.equal(h.requests.some(([name]) => name.startsWith('save_')), false);
  await h.press('Save changes');
  assert.equal(h.requests.find(([name]) => name === 'save_player_profile_details_v4')[1].p_details.date_of_birth, '1987-04-05');
});

test('existing profile keeps a saved birth date when the player changes their ID', async () => {
  const h = await screen({ edit: true, identity: previousCenturyId, birthDate: '1989-10-25' });
  h.change('ID / passport number', leapDayId);
  assert.equal(h.field('Date of birth (YYYY-MM-DD)').value, '1989-10-25');
});
