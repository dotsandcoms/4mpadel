const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const vm = require('node:vm');
const code = ts.transpileModule(fs.readFileSync('supabase/functions/native-license-checkout/index.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const user = { id: '11111111-1111-1111-1111-111111111111', email: 'test@example.com' };
const attemptId = '22222222-2222-2222-2222-222222222222';
const reference = `LIC-${user.id}-${attemptId}`;
function server(options = {}) {
  let handler; const writes = [], calls = []; let issued = false;
  let saved = options.saved === null ? null : { reference, user_id: user.id, player_id: 1, amount: 525, license_type:'full', license_year:2027, event_id:null, channel:'native', ...options.saved };
  const tables = { players: { id: 1, name: 'Test', email:user.email, contact_number:options.missingPhone?'':'0123456789', license_type: options.active ? 'full' : 'none', paid_registration: !!options.active }, license_seasons:{year:2027,price:500,sales_open:options.enabled!==false}, calendar:{id:10,event_name:'Test event',start_date:'2027-02-01',end_date:'2027-02-03',allow_temporary_license:true}, commerce_config: { license_fee_percent:5,fee_label:'Service fee',temp_license_price:120,temp_license_enabled:options.enabled!==false,full_license_price: 500, license_fee_percent: 5, full_license_enabled: options.enabled !== false } };
  const client = { rpc:(name)=>Promise.resolve({data:name==='full_license_quote'?{price:options.policy?(options.priorFull?500:650):500,renewal_eligible:!!options.priorFull,starts_on:'2026-10-15',ends_on:'2027-12-31'}:{full:!!options.fullForEvent},error:null}), auth: { getUser: async () => ({ data: { user: options.signedOut ? null : user } }) }, from: table => {
    const filters = {}; const query = { then: resolve => {
      let data = table === 'native_license_checkouts' ? saved : tables[table];
      if (table === 'players') data = options.noPayer && !filters.id ? null : { ...tables.players, ...(filters.id ? { id: filters.id } : {}) };
      if (table === 'annual_licenses' || table === 'temporary_licenses') data = issued || options.active ? {id:'license-1',revoked_at:options.revoked?'2026-10-01':null} : null;
      if (table === 'native_license_checkouts' && data && Object.entries(filters).some(([k,v]) => data[k] !== v)) data = null;
      return Promise.resolve({ data, error: null }).then(resolve);
    }};
    for (const method of ['select','ilike','maybeSingle','single','is','limit']) query[method] = () => query;
    query.eq = (key,value) => { filters[key]=value; return query; };
    for (const method of ['upsert','update']) query[method] = value => { writes.push({ table, method, value }); if(table==='payments') issued=true; if (table === 'native_license_checkouts') saved = method === 'upsert' ? saved || value : {...saved, ...value}; return query; };
    return query;
  }};
  vm.runInNewContext(code, { exports: {}, require: () => ({ createClient: () => client }), Deno: { env: { get: key => key === 'PAYSTACK_SECRET_KEY' ? 'sk_live_fake' : key === 'SUPABASE_URL' ? 'https://example.supabase.co' : 'fake' }, serve: fn => handler = fn }, Response, Request, URL, AbortSignal,
    fetch: async (url, config) => { calls.push({ url, config }); return Response.json({ status: true, data: url.includes('/verify/') ? { id: 123, reference, status: 'success', domain: 'live', currency: 'ZAR', amount: 52500, customer: { email: user.email }, metadata: { native_user_id: user.id, license_type: options.saved?.license_type || 'full', license_year:options.saved?.license_year??2027 }, ...options.payment } : { authorization_url: 'https://checkout.paystack.com/test' } }); }
  });
  return { writes, calls, call: async body => { const res = await handler(new Request('https://example.test', { method: 'POST', body: JSON.stringify(body) })); return { status: res.status, body: await res.json() }; } };
}
test('anonymous requests cannot read quotes or start payments', async () => { const app=server({signedOut:true}); assert.equal((await app.call({action:'quote',licenseYear:2027})).status,401); assert.equal(app.writes.length,0); });
test('quote is server priced and never calls the gateway', async () => { const app=server(); const result=await app.call({action:'quote',licenseYear:2027,total:1}); assert.equal(result.body.quote.total,525); assert.equal(app.calls.length,0); });
test('closed sales, active licences, stale totals and missing agreement cannot start payment', async () => { for(const options of [{enabled:false},{active:true},{},{}]) { const app=server(options); const result=await app.call({action:'checkout',licenseYear:2027,attemptId,agreed:options.enabled === false || !!options.active,acceptedTotal:1}); assert.equal(result.status,400); assert.equal(app.calls.length,0); assert.equal(app.writes.length,0); } });
test('checkout initializes only the verified user and server amount', async () => { const app=server({saved:null}); const result=await app.call({action:'checkout',licenseYear:2027,attemptId,agreed:true,acceptedTotal:525,email:'other@example.com'}); assert.equal(result.status,200); const body=JSON.parse(app.calls[0].config.body); assert.equal(body.email,user.email); assert.equal(body.amount,52500); assert.equal(body.metadata.native_user_id,user.id); assert.equal(body.callback_url,'https://example.supabase.co/functions/v1/native-license-checkout/return?channel=native'); });
test('retry reuses saved payment instead of creating another gateway transaction', async () => { const app=server({saved:{authorization_url:'https://checkout.paystack.com/previous'}}); const result=await app.call({action:'checkout',licenseYear:2027,attemptId,agreed:true,acceptedTotal:525}); assert.equal(result.body.authorizationUrl,'https://checkout.paystack.com/previous'); assert.equal(app.calls.length,0); });
test('verification cannot access another player’s checkout', async () => { const app=server({saved:{user_id:'other'}}); assert.equal((await app.call({action:'verify',reference})).status,400); assert.equal(app.calls.length,0); assert.equal(app.writes.length,0); });
test('failed, underpaid, test-mode, wrong-currency and wrong-owner payments never activate a licence', async () => { for (const payment of [{status:'failed'},{amount:1},{domain:'test'},{currency:'USD'},{customer:{email:'other@example.com'}},{metadata:{native_user_id:'other',license_type:'full'}}]) { const app=server({payment}); const result=await app.call({action:'verify',reference}); assert.notEqual(result.body.paid,true); assert.equal(app.writes.length,0); } });
test('verified payment uses the webhook ledger key and activates the matching player', async () => { const app=server(); assert.equal((await app.call({action:'verify',reference})).body.paid,true); assert.equal(app.writes[0].table,'payments'); assert.equal(app.writes[0].value.reference,'123'); assert.equal(app.writes[0].value.amount,525); assert.equal(app.writes[0].value.metadata.license_year,2027); assert.equal(app.writes.some(w=>w.table==='players'),false); });

test('yearless annual requests require an app update',async()=>{const app=server();const r=await app.call({action:'quote'});assert.equal(r.status,400);assert.match(r.body.error,/Update the app/);});
test('standalone temporary quotes and purchases require event registration before any write or gateway call',async()=>{for(const action of ['quote','checkout']){const app=server({saved:null});const r=await app.call({action,licenseType:'temporary',eventId:10,attemptId,agreed:true,acceptedTotal:126});assert.equal(r.status,400);assert.equal(r.body.code,'EVENT_CHECKOUT_REQUIRED');assert.equal(app.calls.length,0);assert.equal(app.writes.length,0);}});
test('a new year can be purchased by a prior-year Full holder',async()=>{const app=server({saved:null});const r=await app.call({action:'checkout',licenseYear:2027,attemptId,agreed:true,acceptedTotal:525});assert.equal(r.status,200);assert.equal(app.writes[0].value.license_year,2027);});
test('a checkout cannot be reused for another year',async()=>{const app=server({saved:{license_year:2026}});const r=await app.call({action:'checkout',licenseYear:2027,attemptId,agreed:true,acceptedTotal:525});assert.equal(r.status,400);assert.equal(app.calls.length,0);});
test('a checkout cannot be reused for another beneficiary at the same price',async()=>{const app=server({saved:{player_id:2}});const r=await app.call({action:'checkout',licenseYear:2027,attemptId,agreed:true,acceptedTotal:525});assert.equal(r.status,400);assert.equal(app.calls.length,0);assert.match(r.body.error,/different quote/);});
test('a verified payment cannot restore revoked coverage',async()=>{const app=server({revoked:true});const r=await app.call({action:'verify',reference});assert.equal(r.status,400);assert.match(r.body.error,/administrator review/);});

test('standalone temporary purchases are refused even for a Full holder',async()=>{const app=server({fullForEvent:true});const r=await app.call({action:'quote',licenseType:'temporary',eventId:10});assert.equal(r.body.code,'EVENT_CHECKOUT_REQUIRED');assert.equal(app.calls.length,0);});

test('Full renewals use R500 and new or temporary-only buyers use R650',async()=>{for(const priorFull of [true,false]){const app=server({policy:true,priorFull});const r=await app.call({action:'quote',licenseYear:2027});assert.equal(r.body.quote.base,priorFull?500:650);assert.equal(r.body.quote.isRenewal,priorFull);assert.equal(r.body.quote.startsOn,'2026-10-15');assert.equal(r.body.quote.endsOn,'2027-12-31');}});

test('an incomplete profile reports its missing fields and an edit link',async()=>{const app=server({missingPhone:true});const r=await app.call({action:'quote',licenseYear:2027});assert.equal(r.status,400);assert.equal(r.body.code,'PROFILE_INCOMPLETE');assert.deepEqual(r.body.missingFields,['Mobile number']);assert.equal(r.body.profileUrl,'/profile?edit=true');assert.equal(app.calls.length,0);});

test('an admin without a player profile can quote the selected completed player',async()=>{
  const app=server({noPayer:true,saved:null});
  const r=await app.call({action:'quote',licenseYear:2027,beneficiaryPlayerId:7});
  assert.equal(r.status,200);assert.equal(r.body.quote.beneficiaryName,'Test');
  assert.equal(r.body.quote.forAnotherPlayer,true);assert.equal(r.body.quote.total,525);
  assert.equal(app.calls.length,0);
});
test('checkout validates the selected player and retains the authenticated payer',async()=>{
  const app=server({noPayer:true,saved:null});
  const r=await app.call({action:'checkout',licenseYear:2027,beneficiaryPlayerId:7,attemptId,agreed:true,acceptedTotal:525});
  assert.equal(r.status,200);
  const saved=app.writes.find(w=>w.table==='native_license_checkouts').value;
  assert.equal(saved.player_id,7);assert.equal(saved.user_id,user.id);
  assert.equal(JSON.parse(app.calls[0].config.body).email,user.email);
});
test('a saved checkout can be verified even if the payer has no player profile',async()=>{
  const app=server({noPayer:true});const r=await app.call({action:'verify',reference});
  assert.equal(r.body.paid,true);assert.equal(app.writes[0].table,'payments');
});
test('playing preferences are optional when quoting a completed profile',async()=>{
  const app=server();const r=await app.call({action:'quote',licenseYear:2027});
  assert.equal(r.status,200);assert.equal(r.body.code,undefined);
});

function appLicenseClient() {
  const calls = [], mod = { exports: {} };
  const clientCode = ts.transpileModule(fs.readFileSync('src/lib/licenses.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(clientCode, { module: mod, exports: mod.exports, require: () => ({ supabase: { functions: { invoke: async (name, options) => { calls.push({name,body:options.body}); return { data: { paid: true, quote: {} } }; } } } }) });
  return { ...mod.exports, calls };
}
test('standalone app licence screen refuses temporary quote and checkout before network access', async () => {
  const api = appLicenseClient();
  for (const action of ['quote','checkout']) await assert.rejects(api.invokeLicense({ action, licenseType: 'temporary', eventId: 10 }), { code: 'EVENT_CHECKOUT_REQUIRED' });
  assert.equal(api.calls.length, 0);
});
test('annual app purchases and verification of an older temporary payment still reach checkout', async () => {
  const api = appLicenseClient();
  await api.invokeLicense({ action: 'quote', licenseType: 'full', licenseYear: 2027 });
  await api.invokeLicense({ action: 'checkout', licenseType: 'full', licenseYear: 2027 });
  await api.invokeLicense({ action: 'verify', licenseType: 'temporary', reference: 'existing-reference' });
  assert.equal(api.calls.length, 3); assert.equal(api.calls[2].body.action, 'verify');
  assert.ok(api.calls.every(call => call.name === 'native-license-checkout'));
});

function licenseBenefitsFixture(copy = async () => true) {
  const React = require('react');
  const { act, create } = require('react-test-renderer');
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  const modules = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-native': {
      AccessibilityInfo: { announceForAccessibility: message => calls.push(['announce', message]) },
      Linking: { openURL: async url => { calls.push(['open', url]); } },
      Image: 'Image', Pressable: 'Pressable', Text: 'Text', View: 'View', StyleSheet: { create: value => value },
    },
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    'expo-image': { Image: 'FederationLogo' },
    'expo-router': { Link: 'RouterLink' },
    '@/assets/images/court-sport.png': 1,
    '@/assets/images/samir-salie-sports-performance.jpeg': 2,
    '@/assets/images/little-tuscany-boutique-hotel.jpeg': 3,
    'expo-clipboard': { setStringAsync: number => { calls.push(['copy', number]); return copy(number); } },
    '@/components/home-action': { HomeAction: 'HomeAction' },
    '@/theme/tokens': { lightBrand: {} },
  };
  const loadComponent = file => {
    const mod = { exports: {} };
    const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    vm.runInNewContext(source, { module: mod, exports: mod.exports, require: id => modules[id] });
    return mod.exports;
  };
  return { Benefit: loadComponent('src/components/license-benefits.tsx').LicenseBenefits, loadComponent, React, act, create, calls };
}

const activeBenefitsLicence = { license_type: 'full', status: 'active' };
const benefitBundle = (number, licenses = [activeBenefitsLicence]) => ({ license_number: number, licenses });

test('Licence summary shows the published badge after the image has loaded', async () => {
  const { loadComponent, React, act, create } = licenseBenefitsFixture();
  const { LicenseSummary } = loadComponent('src/components/license-summary.tsx');
  const bundle = { name: 'Jamie Taylor', license_number: ' 4M-000123 ', licenses: [] };
  const render = (logoUrl, license_number = bundle.license_number) => React.createElement(LicenseSummary, { bundle: { ...bundle, license_number }, logoUrl });
  let screen;
  try {
    await act(async () => { screen = create(render('https://example.com/sapa.png')); });
    const logo = () => screen.root.findByType('FederationLogo');
    assert.equal(logo().props.source.uri, 'https://example.com/sapa.png');
    assert.equal(logo().props.style[1].opacity, 0);
    await act(async () => logo().props.onLoad());
    assert.equal(logo().props.style[1], false);
    assert.equal(logo().parent.findByProps({ children: 'Jamie Taylor' }).props.accessibilityRole, 'header');
    const membership = screen.root.findByProps({ accessibilityLabel: 'SAPA licence number 4M-000123' });
    assert.equal(membership.props.children, '4M-000123');
    assert.equal(membership.parent, logo().parent.findByProps({ children: 'Jamie Taylor' }).parent);
    await act(async () => screen.update(render('https://example.com/sapa-new.png')));
    assert.equal(logo().props.style[1].opacity, 0);
    await act(async () => screen.update(render(null, ' ')));
    assert.equal(screen.root.findAllByType('FederationLogo').length, 0);
    assert.equal(screen.root.findAllByProps({ accessibilityLabel: 'SAPA licence number 4M-000123' }).length, 0);
  } finally {
    if (screen) await act(async () => screen.unmount());
  }
});

test('Benefits shows the assigned licence number and copies only that number', async () => {
  const { Benefit, React, act, create, calls } = licenseBenefitsFixture();
  let screen;
  try {
    await act(async () => { screen = create(React.createElement(Benefit, { bundle: benefitBundle('SAPA00017') })); });
    assert.equal(screen.root.findByProps({ accessibilityLabel: 'Court Sport logo' }).props.source, 1);
    assert.equal(screen.root.findByType('RouterLink').props.href, 'https://www.courtsport.co.za/');
    assert.notEqual(screen.root.findByProps({ children: 'Visit courtsport.co.za' }).props.style.textDecorationLine, 'underline');
    assert.equal(screen.root.findByProps({ selectable: true }).props.children, 'SAPA00017');
    const copy = screen.root.findByType('HomeAction');
    assert.equal(copy.props.label, 'Copy number');
    await act(async () => copy.props.onPress());
    assert.deepEqual(calls, [['copy', 'SAPA00017'], ['announce', 'SAPA licence number copied.']]);
    assert.equal(copy.props.label, 'Copied');
  } finally {
    if (screen) await act(async () => screen.unmount());
  }
});

test('Benefits handles an unavailable licence number and offers a manual copy fallback', async () => {
  const { Benefit, React, act, create, calls } = licenseBenefitsFixture(async () => false);
  let screen;
  try {
    await act(async () => { screen = create(React.createElement(Benefit, { bundle: benefitBundle(null) })); });
    assert.equal(screen.root.findAllByType('HomeAction').length, 0);
    assert.ok(screen.root.findAllByType('Text').some(node => node.props.children === '25% off'));
    assert.ok(screen.root.findAllByType('Text').some(node => String(node.props.children).includes('licence number is currently unavailable')));
    await act(async () => screen.update(React.createElement(Benefit, { bundle: benefitBundle('SAPA00017') })));
    await act(async () => screen.root.findByType('HomeAction').props.onPress());
    assert.deepEqual(calls, [['copy', 'SAPA00017']]);
    assert.match(screen.root.findByProps({ accessibilityRole: 'alert' }).props.children, /Select the number/);
    assert.equal(screen.root.findByProps({ selectable: true }).props.children, 'SAPA00017');
  } finally {
    if (screen) await act(async () => screen.unmount());
  }
});

test('Benefits only reveals redemption controls for an active full licence', async () => {
  const { Benefit, React, act, create, calls } = licenseBenefitsFixture();
  let screen;
  try {
    await act(async () => { screen = create(React.createElement(Benefit, { bundle: benefitBundle('SAPA00017') })); });
    for (const licenses of [
      [],
      [{ license_type: 'temporary', status: 'active' }],
      ['expired', 'upcoming', 'revoked'].map(status => ({ license_type: 'full', status })),
    ]) {
      await act(async () => screen.update(React.createElement(Benefit, { bundle: benefitBundle('SAPA00017', licenses) })));
      assert.equal(screen.root.findAllByType('HomeAction').length, 0);
      assert.equal(screen.root.findAllByType('RouterLink').length, 0);
      assert.equal(screen.root.findAllByProps({ selectable: true }).length, 0);
      assert.doesNotMatch(JSON.stringify(screen.toJSON()), /SAPA00017|at checkout/);
    }
    assert.deepEqual(calls, []);
  } finally {
    if (screen) await act(async () => screen.unmount());
  }
});

test('SAPA Benefits can collapse and reopen with each sponsor logo and contact action', async () => {
  const { Benefit, React, act, create, calls } = licenseBenefitsFixture();
  let screen;
  try {
    await act(async () => { screen = create(React.createElement(Benefit, { bundle: benefitBundle(null) })); });
    const rendered = JSON.stringify(screen.toJSON());
    for (const text of ['Samir Salie Sports Performance', 'Special discounted pricing', 'Little Tuscany Boutique Hotel', '30% off', 'Brandon Weir-Smith']) {
      assert.ok(rendered.includes(text), text);
    }
    assert.doesNotMatch(rendered, /directly/);
    const disclosure = screen.root.findByProps({ accessibilityLabel: 'Benefits' });
    assert.equal(disclosure.props.accessibilityState.expanded, true);
    await act(async () => disclosure.props.onPress());
    assert.equal(disclosure.props.accessibilityState.expanded, false);
    assert.equal(screen.root.findAllByType('Image').length, 0);
    assert.equal(screen.root.findAllByProps({ accessibilityRole: 'link' }).length, 0);
    await act(async () => disclosure.props.onPress());
    assert.deepEqual(screen.root.findAllByType('Image').map(node => node.props.source), [1, 2, 3]);
    for (const [source, name] of [[2, 'Samir Salie Sports Performance'], [3, 'Little Tuscany Boutique Hotel']]) {
      const heading = screen.root.findByProps({ source }).parent;
      assert.equal(heading.props.style.flexDirection, 'row');
      assert.equal(heading.findByProps({ children: name }).props.accessibilityRole, 'header');
    }
    const links = screen.root.findAllByType('Pressable').filter(node => node.props.accessibilityRole === 'link');
    assert.equal(links.length, 4);
    assert.ok(links.every(link => link.findByType('Text').props.style.textDecorationLine !== 'underline'));
    assert.deepEqual(links.map(link => link.findAllByType('Ionicons').map(icon => icon.props.name)), [[], ['logo-instagram'], [], ['mail-outline']]);
    assert.equal(links[1].props.accessibilityLabel, 'Samir on Instagram');
    assert.equal(links[3].props.accessibilityLabel, 'marketing@littletuscany.co.za');
    await act(async () => { for (const link of links) link.props.onPress(); });
    assert.deepEqual(calls, [
      ['open', 'tel:+27679943823'],
      ['open', 'https://www.instagram.com/samirsaliesportsperformance/'],
      ['open', 'tel:+27844449111'],
      ['open', 'mailto:marketing@littletuscany.co.za'],
    ]);
  } finally {
    if (screen) await act(async () => screen.unmount());
  }
});

test('the federation licence card and benefits use the current account and clear on sign-out', async () => {
  const React = require('react');
  const { act, create } = require('react-test-renderer');
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const mod = { exports: {} };
  const requests = [];
  let notifyAuth;
  let unsubscribed = false;
  const modules = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-native': { ActivityIndicator: 'ActivityIndicator', Text: 'Text', View: 'View', StyleSheet: { create: styles => styles } },
    'expo-router': { useFocusEffect: callback => React.useEffect(callback, [callback]), useRouter: () => ({ push() {} }) },
    '@/components/home-action': { HomeAction: 'HomeAction' },
    '@/components/license-summary': { LicenseSummary: 'LicenseSummary' },
    '@/components/license-benefits': { LicenseBenefits: 'LicenseBenefits' },
    '@/lib/licenses': { fetchLicenses: () => new Promise(resolve => { requests.push(resolve); }) },
    '@/lib/supabase': { supabase: { auth: { onAuthStateChange(callback) {
      notifyAuth = callback;
      return { data: { subscription: { unsubscribe() { unsubscribed = true; } } } };
    } } } },
    '@/theme/tokens': { lightBrand: {} },
  };
  const source = ts.transpileModule(fs.readFileSync('src/components/sapa/current-licence.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(source, { module: mod, exports: mod.exports, require: id => modules[id] });

  const logoUrl = 'https://example.test/sapa.png';
  const first = { player_id: 1, name: 'First account', licenses: [] };
  const second = { player_id: 2, name: 'Second account', licenses: [] };
  let screen;
  try {
    await act(async () => { screen = create(React.createElement(mod.exports.CurrentSapaLicence, { logoUrl })); });
    await act(async () => notifyAuth('INITIAL_SESSION', { user: { id: 'first' } }));
    assert.equal(requests.length, 1);
    await act(async () => notifyAuth('SIGNED_OUT', null));
    await act(async () => requests[0](first));
    assert.equal(screen.root.findAllByType('LicenseSummary').length, 0);
    assert.equal(screen.root.findAllByType('LicenseBenefits').length, 0);
    assert.deepEqual(screen.root.findAllByType('HomeAction').map(action => action.props.label), [
      'Sign in',
      'Buy or renew a licence',
    ]);

    await act(async () => notifyAuth('SIGNED_IN', { user: { id: 'second' } }));
    await act(async () => requests[1](second));
    assert.equal(screen.root.findByType('LicenseSummary').props.bundle, second);
    assert.equal(screen.root.findByType('LicenseSummary').props.logoUrl, logoUrl);
    const benefits = screen.root.findByType('LicenseBenefits');
    assert.equal(benefits.props.title, 'Member benefits');
    assert.equal(benefits.props.bundle, second);

    await act(async () => notifyAuth('SIGNED_OUT', null));
    assert.equal(screen.root.findAllByType('LicenseBenefits').length, 0);
  } finally {
    if (screen) await act(async () => screen.unmount());
  }
  assert.equal(unsubscribed, true);
});
