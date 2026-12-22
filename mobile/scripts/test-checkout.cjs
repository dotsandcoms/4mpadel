const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const vm = require('node:vm');
const dummyPlayers = require('../../supabase/functions/_shared/dummyEventPlayer.js');
const capacity = require('../supabase/functions/_shared/division-capacity.mjs');
const references = require('../supabase/functions/native-event-checkout/references.mjs');
const source = ts.transpileModule(fs.readFileSync('supabase/functions/native-event-checkout/index.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function server(overrides = {}) {
  let handler, writes = [], emails = [], gatewayCalls = [], rpcCalls = [];
  const tables = {
    calendar: { id: 1, is_manual: true, is_visible: true, sanction_status: 'approved', event_name: 'Test event', start_date: '2099-01-01', end_date: '2099-01-02', payment_method: 'platform' },
    players: { id: 3, name: 'Test player', email: 'player@example.com', contact_number: '0123456789', license_type: 'none', temporary_licenses: [] },
    tournament_divisions: [{ id: 'division-1', name: 'Open', entry_fee: 350 }],
    event_registrations: [], commerce_config: { event_fee_percent: 5, fee_label: 'Booking fee' }, ...overrides.tables,
  };
  if (overrides.split) tables.calendar = { ...tables.calendar, paystack_subaccount_checkout: true };
  const client = {
    auth: { getUser: async () => ({ data: { user: overrides.user === null ? null : { id: '12345678-0000-4000-8000-000000000000', email: 'player@example.com', ...overrides.user } } }) },
    rpc: (name, args) => {
      rpcCalls.push({ name, args });
      if (name === 'prepare_native_checkout_payment') {
        return Promise.resolve({ data: tables.payments ?? { id: 'saved-payment', player_id: args.p_player_id, event_id: args.p_event_id,
          amount: args.p_amount, is_test: args.p_is_test, status: 'processing', reference: args.p_gateway_reference,
          metadata: { ...args.p_metadata, reference: args.p_gateway_reference } } });
      }
      if (name === 'prepare_paystack_split') throw new Error('Native checkout must only call the settlement endpoint for the marked tournament');
      if (name === 'save_native_checkout_url') return Promise.resolve({ data: args.p_url });
      return Promise.resolve({ data: overrides.rpc ? overrides.rpc(name, args) : [], error: name === 'reserve_event_registration_places' ? overrides.capacityError || null : null });
    },
    from: table => {
      const query = { then: (resolve, reject) => Promise.resolve({ data: tables[table], error: null }).then(resolve, reject) };
      for (const method of ['select', 'eq', 'ilike', 'neq', 'in', 'maybeSingle']) query[method] = () => query;
      for (const method of ['insert', 'update', 'upsert']) query[method] = value => { writes.push({ table, method, value }); return query; };
      return query;
    },
  };
  vm.runInNewContext(source, { exports: {}, require: name => {
    if (name === './references.mjs') return references;
    if (name === '../_shared/division-capacity.mjs') return capacity;
    if (name.endsWith('/dummyEventPlayer.js')) return dummyPlayers;
    return { createClient: () => client };
  },
    Deno: { env: { get: name => name === 'PUSH_TEST_RECIPIENTS' ? overrides.testRecipients : 'test' }, serve: fn => { handler = fn; } },
    Response, Request, URL, Date: overrides.now ? class extends Date { constructor(...args) { super(...(args.length ? args : [overrides.now])); } static now() { return new Date(overrides.now).getTime(); } } : Date, Intl, Number, Set, Error, JSON, AbortSignal,
    fetch: async (url, options) => {
      if (url === 'https://api.paystack.co/transaction/initialize' && overrides.gateway) {
        const payment = JSON.parse(options.body);
        gatewayCalls.push(payment);
        return Response.json({ status: true, data: { authorization_url: 'https://checkout.paystack.com/test', reference: payment.reference } });
      }
      if (url.endsWith('/functions/v1/paystack-organisation-settlement') && overrides.split) {
        const payment = JSON.parse(options.body);
        gatewayCalls.push(payment);
        assert.equal(options.headers.Authorization, 'Bearer test');
        return Response.json(overrides.splitError || { authorizationUrl: 'https://checkout.paystack.com/test-split' },
          { status: overrides.splitError ? 409 : 200 });
      }
      if (!url.endsWith('/functions/v1/send-email')) throw new Error('Tests must not contact a payment gateway');
      emails.push(JSON.parse(options.body));
      return Response.json(overrides.emailFailure ? { error: 'provider unavailable' } : { success: true }, { status: overrides.emailFailure ? 500 : 200 });
    },
  });
  return { writes, emails, gatewayCalls, rpcCalls, get: url => handler(new Request(url)), call: async input => {
    const response = await handler(new Request('https://example.test', { method: 'POST', headers: { Authorization: 'Bearer test' }, body: JSON.stringify({ action: 'quote', eventId: 1, divisionIds: ['division-1'], ...input }) }));
    return { status: response.status, body: await response.json() };
  } };
}
test('checkout requires a verified account before any write', async () => {
  const app = server({ user: null });
  assert.equal((await app.call({ action: 'checkout' })).status, 401);
  assert.equal(app.writes.length, 0);
});
test('server ignores client pricing and calculates its own total', async () => {
  const app = server();
  const { body } = await app.call({ total: 1, entry_fee: 1, acceptedTotal: 1 });
  assert.equal(body.quote.total, 367.5);
  assert.equal(body.quote.fee, 17.5);
  assert.equal(app.writes.length, 0);
});
test('changed checkout totals require another review before any write', async () => {
  const app = server();
  const result = await app.call({ action: 'checkout', agreed: true, acceptedTotal: 350 });
  assert.equal(result.status, 409);
  assert.equal(app.writes.length, 0);
});
test('non-admins cannot use test payments to obtain paid entries', async () => {
  const app = server();
  const result = await app.call({ isTest: true });
  assert.match(result.body.error, /administrators only/);
  assert.equal(app.writes.length, 0);
});
test('cancelled and closed events cannot be checked out', async () => {
  for (const change of [{ event_status: 'cancelled' }, { registration_closes_at: '2000-01-01' }]) {
    const app = server({ tables: { calendar: { id: 1, is_manual: true, ...change } } });
    assert.equal((await app.call({ action: 'checkout' })).status, 400);
    assert.equal(app.writes.length, 0);
  }
});
test('licence obligations cannot be bypassed by client state', async () => {
  const app = server({ tables: { tournament_divisions: [{ id: 'division-1', name: 'Open', entry_fee: 350, license_required: true }] } });
  const result = await app.call({ hasLicence: true });
  assert.match(result.body.error, /SAPA licence/);
  assert.equal(app.writes.length, 0);
});

test('a saved entry in a full licensed division can load options and pay without a new place', async () => {
  const entry = { id: 'saved', division_id: 'division-1', division: "Men's 40+", full_name: 'Test player',
    email: 'player@example.com', status: 'registered', payment_status: 'pending' };
  const app = server({ gateway: true, tables: {
    event_registrations: [entry], commerce_config: { temp_license_enabled: true, temp_license_price: 120 },
    tournament_divisions: [{ id: entry.division_id, name: entry.division, entry_fee: 600, entry_limit: 1, license_required: true }],
  }, rpc: name => name === 'get_event_registrations_for_matching' ? [entry] : [] });
  const discover = { mode: 'pay', divisionIds: [], selections: [] };
  const options = await app.call(discover);
  assert.equal(options.status, 200, JSON.stringify(options.body));
  assert.equal(options.body.quote.entries[0].id, entry.id);
  assert.equal(options.body.quote.entries[0].unitFee, 600);
  assert.equal(options.body.quote.licenseTotal, 0);
  const selected = { mode: 'pay', selections: [{ divisionId: entry.division_id, payForSelf: true, payForPartner: false }] };
  const checkout = { action: 'checkout', agreed: true, acceptedTotal: 600, attemptId: '11111111-1111-4111-8111-111111111111' };
  assert.match((await app.call(selected)).body.error, /Select a SAPA licence/);
  assert.match((await app.call({ ...discover, ...checkout })).body.error, /Select a SAPA licence/);
  assert.match((await app.call({ ...selected, ...checkout })).body.error, /Select a SAPA licence/);
  const licensed = { ...selected, licenseChoice: 'temporary' };
  assert.equal((await app.call(licensed)).body.quote.total, 720);
  assert.equal((await app.call({ ...licensed, ...checkout })).status, 409);
  assert.equal(app.gatewayCalls.length, 0);
  const paid = await app.call({ ...licensed, ...checkout, acceptedTotal: 720 });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(app.gatewayCalls.length, 1);
  assert.equal(app.gatewayCalls[0].amount, 72000);
  assert.deepEqual(app.gatewayCalls[0].metadata.covers.map(item => item.type), ['entry', 'license']);
  assert.deepEqual(app.gatewayCalls[0].metadata.registration_rows, []);
  assert.ok(!app.rpcCalls.some(call => call.name === 'reserve_event_registration_places'));
});

test('payment options load before a partner licence is chosen and only selected players need coverage', async () => {
  const self = { id: 'self', email: 'player@example.com', division_id: 'division-1', division: 'Open',
    payment_status: 'pending', status: 'registered', partner_email: 'partner@example.com', full_name: 'Test player' };
  const partner = { ...self, id: 'partner', full_name: 'Partner', email: self.partner_email, partner_email: self.email, registered_by: self.email };
  const app = server({ tables: {
    event_registrations: [self, partner], commerce_config: { temp_license_enabled: true, temp_license_price: 120 },
    tournament_divisions: [{ id: 'division-1', name: 'Open', entry_fee: 600, license_required: true }],
  }, rpc: (name, args) => {
    if (name === 'player_license_eligibility') return { full: args.p_player_id === 3 };
    if (name === 'find_registration_partner') return [{ id: 4, email: partner.email, name: 'Partner' }];
    return [];
  } });
  const options = await app.call({ mode: 'pay', divisionIds: [] });
  assert.equal(options.status, 200, JSON.stringify(options.body));
  assert.equal(options.body.quote.entries[0].partnerEmail, partner.email);
  const request = { mode: 'pay', selections: [{ divisionId: self.division_id, payForSelf: true, payForPartner: false }] };
  assert.equal((await app.call(request)).body.quote.total, 600);
  const partnerOnly = { divisionId: self.division_id, payForSelf: false, payForPartner: true };
  assert.match((await app.call({ mode: 'pay', selections: [partnerOnly] })).body.error, /SAPA licence for Partner/);
  const chosen = await app.call({ mode: 'pay', selections: [{ ...partnerOnly, licenseChoice: 'temporary' }] });
  assert.equal(chosen.body.quote.total, 720);
  assert.equal(chosen.body.quote.entries[0].payForSelf, false);
});

test('a player paired with a dummy can pay their own entry without charging or recreating the dummy', async () => {
  const player = { id: 'self', email: 'player@example.com', division_id: 'division-1', division: 'Open', status: 'registered',
    payment_status: 'pending', full_name: 'Test player', partner_email: 'placeholder@dummy.4mpadel.invalid',
    partner_name: 'Guest', partner_payment_status: 'pending' };
  const partner = { ...player, id: 'partner', full_name: player.partner_name, email: player.partner_email, partner_email: player.email };
  const app = server({ gateway: true, tables: { event_registrations: [player, partner] } });
  const options = await app.call({ mode: 'pay', divisionIds: [] });
  assert.equal(options.status, 200, JSON.stringify(options.body));
  const [option] = options.body.quote.entries;
  assert.equal(option.partnerEmail, null);
  assert.equal(option.partnerName, 'Guest');
  assert.equal(option.partnerPaymentStatus, null);
  assert.equal(option.payForPartner, false);
  assert.equal(options.body.quote.total, 367.5);
  const dummyOnly = await app.call({ mode: 'pay', payForSelf: false, payForPartner: true });
  assert.equal(dummyOnly.status, 400);
  assert.match(dummyOnly.body.error, /No outstanding entry fees/);

  // An installed client can still send an explicit flag from a stale screen.
  const checkout = await app.call({ mode: 'pay', action: 'checkout', agreed: true, acceptedTotal: 367.5,
    attemptId: '11111111-1111-4111-8111-111111111111', payForPartner: true });
  assert.equal(checkout.status, 200, JSON.stringify(checkout.body));
  assert.equal(app.gatewayCalls.length, 1);
  assert.deepEqual(app.gatewayCalls[0].metadata.covers.map(cover => cover.email), [player.email]);
  assert.deepEqual(app.gatewayCalls[0].metadata.registration_rows, []);
  assert.ok(!app.rpcCalls.some(call => call.name === 'find_registration_partner' || call.name === 'reserve_event_registration_places'));
});

test('a full division stops new teams at review but keeps an existing solo place usable', async () => {
  const division = { id: 'division-1', name: "Men's 40+", entry_fee: 600, entry_limit: 16 };
  const roster = Array.from({ length: 16 }, (_, i) => ({ id: String(i), division_id: division.id, division: division.name,
    email: 'solo' + i + '@example.com', status: 'registered', payment_status: 'pending' }));
  const app = server({ tables: { tournament_divisions: [division] }, rpc: (name, args) => {
    if (name === 'get_event_registrations_for_matching') return roster;
    if (name === 'find_registration_partner') return [{ id: 4, name: 'Partner', email: args.p_email }];
    return [];
  } });
  for (const partnerEmail of ['', 'new@example.com']) {
    const result = await app.call({ partnerEmail, payForPartner: false });
    assert.equal(result.status, 400);
    assert.match(result.body.error, /Men's 40\+.*16 team places/);
  }
  assert.equal((await app.call({ partnerEmail: roster[0].email, payForPartner: false })).status, 200);
  roster[1].status = 'withdrawn';
  assert.equal((await app.call({ partnerEmail: 'new@example.com' })).status, 200);
  assert.equal(app.writes.length, 0);
  assert.ok(!app.rpcCalls.some(call => call.name === 'reserve_event_registration_places'));
});

test('payment-only keeps the existing partner and rejects a division outside the user’s entries', async () => {
  const app = server({ tables: { event_registrations: [{ id: 'entry-1', email: 'player@example.com', division_id: 'division-1', division: 'Open', full_name: 'Test player', partner_name: 'Original partner', partner_email: 'original@example.com', payment_status: 'pending', status: 'registered' }] } });
  const invalid = await app.call({ mode: 'pay', divisionIds: ['injected-division'] });
  assert.equal(invalid.status, 400);
  const { body, status } = await app.call({ mode: 'pay', divisionIds: ['division-1'], partnerEmail: 'replacement@example.com' });
  assert.equal(status, 200);
  assert.equal(body.quote.mode, 'pay');
  assert.equal(body.quote.entries[0].partnerName, 'Original partner');
  assert.equal(body.quote.total, 367.5);
  assert.equal(app.writes.length, 0);
});
test('payment-only can cover one person in one division', async () => {
  const registrations = [
    { id: 'self-a', email: 'player@example.com', division_id: 'a', division: 'Open', full_name: 'Test player', partner_email: 'partner@example.com', payment_status: 'pending', status: 'registered' },
    { id: 'partner-a', email: 'partner@example.com', partner_email: 'player@example.com', registered_by: 'player@example.com', division_id: 'a', division: 'Open', full_name: 'Partner', payment_status: 'pending', status: 'registered' },
    { id: 'self-b', email: 'player@example.com', division_id: 'b', division: 'Mixed', full_name: 'Test player', payment_status: 'pending', status: 'registered' },
  ];
  const app = server({ tables: { tournament_divisions: [{ id: 'a', name: 'Open', entry_fee: 350 }, { id: 'b', name: 'Mixed', entry_fee: 200 }], event_registrations: registrations } });
  const partnerOnly = await app.call({ mode: 'pay', divisionIds: ['a'], selections: [{ divisionId: 'a', payForSelf: false, payForPartner: true }] });
  assert.equal(partnerOnly.status, 200);
  assert.equal(partnerOnly.body.quote.base, 350);
  assert.deepEqual(Array.from(partnerOnly.body.quote.entries, entry => entry.division), ['Open']);
  assert.equal(partnerOnly.body.quote.entries[0].payForSelf, false);
  assert.equal(partnerOnly.body.quote.entries[0].payForPartner, true);
  const selfOnly = await app.call({ mode: 'pay', divisionIds: ['b'], selections: [{ divisionId: 'b', payForSelf: true, payForPartner: false }] });
  assert.equal(selfOnly.status, 200);
  assert.equal(selfOnly.body.quote.base, 200);
  assert.deepEqual(Array.from(selfOnly.body.quote.entries, entry => entry.division), ['Mixed']);
  assert.equal(app.writes.length, 0);
});
test('payment-only refuses missing, paid, withdrawn and another account entries', async () => {
  for (const regs of [[], [{ email: 'player@example.com', payment_status: 'paid' }], [{ email: 'player@example.com', payment_status: 'pending', status: 'withdrawn' }], [{ email: 'other@example.com', payment_status: 'pending' }]]) {
    const app = server({ tables: { event_registrations: regs } });
    assert.equal((await app.call({ mode: 'pay' })).status, 400);
    assert.equal(app.writes.length, 0);
  }
});
test('payment-only direct-organiser checkout does not rewrite registration or partner rows', async () => {
  const app = server({ tables: { calendar: { id: 1, is_manual: true, payment_method: 'eft' }, event_registrations: [{ id: 'entry-1', email: 'player@example.com', division_id: 'division-1', division: 'Open', payment_status: 'pending', status: 'registered' }] } });
  const result = await app.call({ mode: 'pay', action: 'checkout', agreed: true, acceptedTotal: 367.5, attemptId: '11111111-1111-1111-1111-111111111111' });
  assert.equal(result.status, 200);
  assert.equal(result.body.paymentPending, true);
  assert.equal(app.writes.length, 0);
});

test('payment review restores partner entries registered by the payer, with an explicit opt-out', async () => {
  const app = server({ tables: { event_registrations: [
    { id: 'self', email: 'player@example.com', division_id: 'division-1', division: 'Open', full_name: 'Test player', partner_email: 'partner@example.com', payment_status: 'pending', status: 'registered' },
    { id: 'partner', email: 'partner@example.com', partner_email: 'player@example.com', registered_by: 'player@example.com', division_id: 'division-1', division: 'Open', full_name: 'Original partner', payment_status: 'pending', status: 'registered' },
  ] } });
  const restored = await app.call({ mode: 'pay' });
  assert.equal(restored.body.quote.base, 700);
  assert.equal(restored.body.quote.entries[0].partnerName, 'Original partner');
  assert.equal(restored.body.quote.entries[0].playerCount, 2);
  const selfOnly = await app.call({ mode: 'pay', payForPartner: false });
  assert.equal(selfOnly.body.quote.base, 350);
  assert.equal(app.writes.length, 0);
});

test('payment review does not treat a solo entry as partnered with another entry it created', async () => {
  const app = server({ tables: { event_registrations: [
    { id: 'self', email: 'player@example.com', division_id: 'division-1', division: 'Open', full_name: 'Test player', partner_name: null, partner_email: null, payment_status: 'pending', status: 'registered' },
    { id: 'other', email: 'other@example.com', registered_by: 'player@example.com', division_id: 'division-1', division: 'Open', full_name: 'Other player', partner_name: null, partner_email: null, payment_status: 'paid', status: 'registered' },
  ] } });
  const { body, status } = await app.call({ mode: 'pay' });
  assert.equal(status, 200);
  assert.equal(body.quote.entries[0].partnerEmail, null);
  assert.equal(body.quote.entries[0].partnerName, null);
  assert.equal(body.quote.entries[0].partnerPaymentStatus, null);
  assert.equal(body.quote.entries[0].canCustomizePartner, false);
  assert.equal(body.quote.base, 350);
  assert.equal(body.quote.entries[0].playerCount, 1);
});

test('different divisions retain independent partner and payer choices', async () => {
  const partners = [{ id: 4, name: 'Partner One', email: 'one@example.com' }, { id: 5, name: 'Partner Two', email: 'two@example.com' }];
  const app = server({ tables: { tournament_divisions: [{ id: 'a', name: 'Open', entry_fee: 350 }, { id: 'b', name: 'Mixed', entry_fee: 200 }] }, rpc: (name, args) => name === 'find_registration_partner' ? partners.filter(p => p.email === args.p_email) : [] });
  const { body, status } = await app.call({ selections: [{ divisionId: 'a', partnerEmail: 'one@example.com', payForPartner: true }, { divisionId: 'b', partnerEmail: 'two@example.com', payForPartner: false }] });
  assert.equal(status, 200);
  assert.equal(body.quote.base, 900);
  assert.equal(body.quote.entries[0].partnerName, 'Partner One');
  assert.equal(body.quote.entries[1].partnerName, 'Partner Two');
  assert.equal(body.quote.entries[1].playerCount, 1);
  assert.equal(app.writes.length, 0);
});
test('licence choices use published prices and are charged once across divisions', async () => {
  const app = server({ tables: { tournament_divisions: [{ id: 'a', name: 'Open', entry_fee: 350, license_required: true }, { id: 'b', name: 'Mixed', entry_fee: 200, license_required: true }], commerce_config: { event_fee_percent: 5, temp_license_enabled: true, temp_license_price: 120, license_fee_percent: 10 } } });
  const { body, status } = await app.call({ selections: [{ divisionId: 'a' }, { divisionId: 'b' }], licenseChoice: 'temporary', licensePrice: 1 });
  assert.equal(status, 200);
  assert.equal(body.quote.licenseTotal, 132);
  assert.equal(body.quote.licenseItems.length, 1);
  assert.equal(body.quote.total, 709.5);
  assert.equal(app.writes.length, 0);
});
test('unavailable temporary licences cannot be purchased by client override', async () => {
  const app = server({ tables: { tournament_divisions: [{ id: 'division-1', name: 'Open', entry_fee: 350, license_required: true }], commerce_config: { temp_license_enabled: false, temp_license_price: 120 } } });
  const result = await app.call({ licenseChoice: 'temporary', temp_license_enabled: true });
  assert.notEqual(result.status, 200);
  assert.match(result.body.error, /not available/);
  assert.equal(app.writes.length, 0);
});

test('sponsor details persist with registration and explicit removal clears the logo', async () => {
  const event = { id: 1, is_manual: true, start_date: '2099-01-01', payment_method: 'eft', collect_tshirt_size: true, allow_tshirt_logo_upload: true, allow_tshirt_sponsor_name: true };
  const app = server({ tables: { calendar: event } });
  const result = await app.call({ action: 'checkout', attemptId: '12345678-1234-1234-1234-123456789abc', agreed: true, acceptedTotal: 367.5, tshirtSize: 'M', tshirtSponsorName: '  NOX  ', tshirtLogoUrl: 'test/storage/v1/object/public/profile-pics/tshirt-logos/1/player_unique.png' });
  assert.equal(result.status, 200);
  const row = app.writes.find(w => w.table === 'event_registrations').value[0];
  assert.equal(row.tshirt_sponsor_name, 'NOX');
  assert.equal(row.tshirt_logo_url, 'test/storage/v1/object/public/profile-pics/tshirt-logos/1/player_unique.png');
  const retry = server({ tables: { calendar: event, event_registrations: [{ id: 'r1', event_id: 1, email: 'player@example.com', full_name: 'Test player', division_id: 'division-1', division: 'Open', status: 'registered', payment_status: 'pending', tshirt_logo_url: row.tshirt_logo_url }] } });
  const cleared = await retry.call({ mode: 'pay', action: 'checkout', attemptId: '12345678-1234-1234-1234-123456789abc', agreed: true, acceptedTotal: 367.5, tshirtLogoUrl: '' });
  assert.equal(cleared.status, 200);
  assert.equal(retry.writes[0].value[0].tshirt_logo_url, null);
  assert.equal(retry.writes[0].value[0].payment_status, 'pending');
});
test('disabled sponsor settings ignore supplied customisations', async () => {
  const app = server({ tables: { calendar: { id: 1, is_manual: true, start_date: '2099-01-01', payment_method: 'eft' } } });
  await app.call({ action: 'checkout', attemptId: '12345678-1234-1234-1234-123456789abc', agreed: true, acceptedTotal: 367.5, tshirtLogoUrl: 'https://untrusted.example/logo', tshirtSponsorName: 'Ignored' });
  const row = app.writes[0].value[0];
  assert.equal(row.tshirt_logo_url, undefined);
  assert.equal(row.tshirt_sponsor_name, undefined);
});
test('checkout rejects logo URLs outside the event storage folder', async () => {
  const app = server({ tables: { calendar: { id: 1, is_manual: true, start_date: '2099-01-01', collect_tshirt_size: true, allow_tshirt_logo_upload: true } } });
  const result = await app.call({ tshirtSize: 'M', tshirtLogoUrl: 'https://untrusted.example/logo.png' });
  assert.notEqual(result.status, 200);
  assert.match(result.body.error, /Upload a logo for this event/);
  assert.equal(app.writes.length, 0);
});
test('new partner logo is kept on the partner row, independently of the payer logo', async () => {
  const app = server({ tables: { calendar: { id: 1, is_manual: true, start_date: '2099-01-01', payment_method: 'eft', collect_tshirt_size: true, allow_tshirt_logo_upload: true } }, rpc: name => name === 'find_registration_partner' ? [{ name: 'Partner', email: 'partner@example.com' }] : [] });
  const prefix = 'test/storage/v1/object/public/profile-pics/tshirt-logos/1/';
  const result = await app.call({ action: 'checkout', attemptId: '12345678-1234-1234-1234-123456789abc', agreed: true, acceptedTotal: 735, tshirtSize: 'M', tshirtLogoUrl: prefix + 'self.png', selections: [{ divisionId: 'division-1', partnerEmail: 'partner@example.com', payForPartner: true, tshirtSize: 'L', tshirtLogoUrl: prefix + 'partner.png' }] });
  assert.equal(result.status, 200);
  const rows = app.writes[0].value;
  assert.equal(rows.find(r => r.email === 'player@example.com').tshirt_logo_url, prefix + 'self.png');
  assert.equal(rows.find(r => r.email === 'partner@example.com').tshirt_logo_url, prefix + 'partner.png');
});

const freeCheckout = { action: 'checkout', agreed: true, acceptedTotal: 0, attemptId: '11111111-1111-1111-1111-111111111111' };
const freeDivision = { tournament_divisions: [{ id: 'division-1', name: 'Open', entry_fee: 0 }] };
test('native free checkout sends a registration email after saving, without claiming a payment', async () => {
  const app = server({ tables: freeDivision });
  const result = await app.call(freeCheckout);
  assert.equal(result.body.registered, true);
  assert.equal(app.emails.length, 1);
  assert.equal(app.emails[0].to, 'player@example.com');
  assert.equal(app.emails[0].template, 'event_registration');
  assert.equal(app.emails[0].variables.paymentMethod, 'free');
  assert.equal(app.emails[0].variables.amountDue, 'R 0.00');
  assert.ok(app.writes.some(w => w.table === 'event_registrations'));
});
test('email failure never turns a saved registration into a checkout failure', async () => {
  const app = server({ tables: freeDivision, emailFailure: true });
  const result = await app.call(freeCheckout);
  assert.equal(result.status, 200);
  assert.equal(result.body.registered, true);
  assert.match(result.body.emailWarning, /entry is saved/);
});
test('a checkout retry for an existing active entry does not resend email', async () => {
  const app = server({ tables: freeDivision, rpc: name => name === 'get_event_registrations_for_matching'
    ? [{ id: 'existing', email: 'player@example.com', division: 'Open', status: 'registered', payment_status: 'paid' }] : [] });
  const result = await app.call(freeCheckout);
  assert.equal(result.body.registered, true);
  assert.equal(app.emails.length, 0);
});
test('test recipient scope also limits native registration emails', async () => {
  for (const testRecipients of ['', 'someone-else@example.com']) {
    const app = server({ tables: freeDivision, testRecipients });
    assert.equal((await app.call(freeCheckout)).body.registered, true);
    assert.equal(app.emails.length, 0);
  }
});

test('valid private access grant never bypasses closed registration', async () => {
  for (const action of ['quote', 'checkout']) {
    const app = server({ tables: { calendar: { id: 1, is_manual: true, registration_access: 'code', registration_closes_at: '2000-01-01T00:00:00Z' } }, rpc: () => true });
    const result = await app.call({ action, accessGrantId: 'valid-grant', agreed: true });
    assert.equal(result.status, 400);
    assert.match(result.body.error, /Registration has closed/);
    assert.equal(app.writes.length, 0);
    assert.equal(app.emails.length, 0);
  }
});

test('payment return redirects only to the fixed native event screen and never marks payment paid', async () => {
  const app = server();
  const reference = 'MOBILE-12345678-11111111-1111-1111-1111-111111111111';
  const response = await app.get(`https://example.test/functions/v1/native-event-checkout/return?event_id=553&reference=${reference}&mode=pay&redirect=https://evil.test`);
  assert.equal(response.status,302);
  const target=new URL(response.headers.get('location'));
  assert.equal(target.protocol,'fourmpadel:');assert.equal(target.hostname,'events');assert.equal(target.pathname,'/register');assert.equal(target.searchParams.get('id'),'553');assert.equal(target.searchParams.get('mode'),'pay');assert.equal(target.searchParams.get('pay_ref'),reference);
  assert.equal(app.writes.length,0);assert.equal(app.emails.length,0);
  assert.equal((await app.get('https://example.test/functions/v1/native-event-checkout/return?event_id=bad&reference=bad')).status,400);
});

test('new native checkout gives Paystack the app return endpoint', async () => {
 const app=server({gateway:true});
 const result=await app.call({action:'checkout',agreed:true,acceptedTotal:367.5,attemptId:'11111111-1111-1111-1111-111111111111'});
 assert.equal(result.status,200);assert.equal(app.gatewayCalls.length,1);
 assert.equal(app.rpcCalls.some(call => call.name === 'prepare_paystack_split'), false);
 assert.equal(app.gatewayCalls[0].subaccount, undefined);
 assert.equal(app.gatewayCalls[0].callback_url,'test/functions/v1/native-event-checkout/return?event_id=1');
 assert.match(app.gatewayCalls[0].reference, /^MOBILE-TEST-EVENT-\d{23}$/);
 assert.equal(result.body.reference,'MOBILE-12345678-11111111-1111-1111-1111-111111111111');
 assert.equal(result.body.authorizationUrl,'https://checkout.paystack.com/test');
});

test('an opted-in tournament uses the settlement service and never falls back to the primary account', async () => {
  const attempt = { action: 'checkout', agreed: true, acceptedTotal: 367.5, attemptId: '11111111-1111-1111-1111-111111111111' };
  const app = server({ split: { code: 'ACCT_fixture' } });
  const result = await app.call(attempt);
  assert.equal(result.status, 200);
  assert.equal(result.body.authorizationUrl, 'https://checkout.paystack.com/test-split');
  assert.deepEqual(app.gatewayCalls, [{ action: 'native_checkout', paymentId: 'saved-payment', mode: 'register' }]);
  const paused = server({ split: { code: 'ACCT_fixture' }, splitError: { error: 'Online payments are paused.' } });
  const blocked = await paused.call(attempt);
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.error, /paused/);
  assert.deepEqual(paused.gatewayCalls, [{ action: 'native_checkout', paymentId: 'saved-payment', mode: 'register' }]);
});

test('adding a partner to a paid solo entry charges only the new partner', async () => {
  const existing = { id: 'entry-1', email: 'player@example.com', division_id: 'division-1', division: 'Open', full_name: 'Test player', partner_email: null, payment_status: 'paid', status: 'registered' };
  const app = server({ tables: { event_registrations: [existing] }, rpc: name => name === 'get_event_registrations_for_matching' ? [existing] : name === 'find_registration_partner' ? [{ name: 'Partner', email: 'partner@example.com' }] : [] });
  const { body, status } = await app.call({ partnerEmail: 'partner@example.com', payForPartner: true });
  assert.equal(status, 200);
  assert.equal(body.quote.total, 367.5);
  assert.equal(body.quote.entries[0].paymentStatus, 'paid');
  assert.equal(body.quote.entries[0].playerCount, 1);
  assert.equal(app.writes.length, 0);
});

test('a full division stops native checkout before creating a payment or calling Paystack', async () => {
  const app = server({ gateway: true, capacityError: new Error('Open is full (maximum 24 teams).') });
  const result = await app.call({ action: 'checkout', agreed: true, acceptedTotal: 367.5, attemptId: '11111111-1111-1111-1111-111111111111' });
  assert.equal(result.status, 400);
  assert.match(result.body.error, /is full/);
  assert.equal(app.writes.length, 0);
  assert.equal(app.gatewayCalls.length, 0);
  assert.equal(app.rpcCalls.filter(call => call.name === 'reserve_event_registration_places').length, 1);
});

test('native payment starts only after its pending registration places are reserved', async () => {
  const app = server({ gateway: true });
  const result = await app.call({ action: 'checkout', agreed: true, acceptedTotal: 367.5, attemptId: '11111111-1111-1111-1111-111111111111' });
  assert.equal(result.status, 200);
  const reservation = app.rpcCalls.find(call => call.name === 'reserve_event_registration_places');
  assert.equal(reservation.args.p_rows[0].payment_status, 'pending');
  assert.equal(reservation.args.p_rows[0].division, 'Open');
  assert.equal(app.gatewayCalls.length, 1);
});

test('closed event and division still accept payment for existing active entries only', async () => {
  const entry = { id: 'self-entry', email: 'player@example.com', full_name: 'Test player', division_id: 'division-1', division: 'Open', payment_status: 'pending', status: 'registered' };
  const closed = { calendar: { id: 1, is_manual: true, start_date: '2020-01-01', end_date: '2020-01-02', registration_closes_at: '2020-01-01', payment_method: 'platform' },
    tournament_divisions: [{ id: 'division-1', name: 'Open', entry_fee: 350, entries_close_at: '2020-01-01' }], event_registrations: [entry] };
  const app = server({ gateway: true, tables: closed });
  const result = await app.call({ mode: 'pay', action: 'checkout', agreed: true, acceptedTotal: 367.5, attemptId: '11111111-1111-1111-1111-111111111111', partnerEmail: 'unregistered@example.com' });
  assert.equal(result.status, 200);
  assert.equal(app.gatewayCalls.length, 1);
  assert.equal(app.gatewayCalls[0].metadata.covers.length, 1);
  assert.equal(app.gatewayCalls[0].metadata.covers[0].email, entry.email);
  assert.ok(app.gatewayCalls[0].metadata.registration_rows.every(r => r.email === entry.email));
  for (const registrations of [[], [{ ...entry, status: 'withdrawn' }], [{ ...entry, email: 'other@example.com' }]]) {
    const absent = server({ gateway: true, tables: { ...closed, event_registrations: registrations } });
    assert.equal((await absent.call({ mode: 'pay' })).status, 400);
    assert.equal(absent.gatewayCalls.length, 0);
  }
  const newcomer = server({ tables: closed });
  assert.equal((await newcomer.call({})).status, 400);
  assert.equal(newcomer.writes.length, 0);
});

test('current profile flags do not qualify a player for a different event year', async()=>{const app=server({tables:{players:{id:3,name:'Prior holder',email:'player@example.com',contact_number:'0123',license_type:'full',paid_registration:true},tournament_divisions:[{id:'division-1',name:'Open',entry_fee:350,license_required:true}]},rpc:name=>name==='player_license_eligibility'?{year:2027,full:false,temporary:false}:[]});const r=await app.call({});assert.equal(r.status,400);assert.match(r.body.error,/Select a SAPA licence/);});
test('prepaid future coverage qualifies for its event even before the profile Full flag changes',async()=>{const app=server({tables:{tournament_divisions:[{id:'division-1',name:'Open',entry_fee:350,license_required:true}]},rpc:name=>name==='player_license_eligibility'?{year:2027,full:true,temporary:false}:[]});const r=await app.call({});assert.equal(r.status,200);assert.equal(r.body.quote.total,367.5);});
test('a 2026 event sells immediately-valid 2027 Full licenses with individual renewal prices',async()=>{
  const partner={id:4,name:'Previous Full holder',email:'partner@example.com',license_type:'none',paid_registration:false};
  const app=server({now:'2026-10-15T10:00:00Z',tables:{calendar:{id:1,is_manual:true,start_date:'2026-11-01',end_date:'2026-11-02',payment_method:'platform'},license_seasons:{year:2027,price:650,renewal_price:500,sales_open:true},tournament_divisions:[{id:'division-1',name:'Open',entry_fee:350,license_required:true}],commerce_config:{event_fee_percent:5,license_fee_percent:0,temp_license_enabled:true,temp_license_price:120}},rpc:(name,args)=>name==='player_license_eligibility'?{year:2026,full:false,temporary:false,purchase_year:2027}:name==='find_registration_partner'?[partner]:name==='full_license_quote'?{price:args.p_player_id===4?500:650,sales_open:true}:[]});
  const r=await app.call({licenseChoice:'full',selections:[{divisionId:'division-1',partnerEmail:partner.email,payForPartner:true,licenseChoice:'full'}]});
  assert.equal(r.status,200);assert.equal(r.body.quote.licenseTotal,1150);assert.equal(r.body.quote.total,1885);
});


test('late-payment switch blocks closed event and division checkout before writes or charges', async () => {
  const entry = { id: 'existing', email: 'player@example.com', full_name: 'Test player', division_id: 'division-1', division: 'Open', payment_status: 'pending', status: 'registered' };
  for (const [eventClose, divisionClose] of [['2000-01-01', null], ['2099-01-01', '2000-01-01']]) {
    const app = server({ gateway: true, tables: { calendar: { id: 1, is_manual: true, registration_closes_at: eventClose, allow_payments_after_close: false }, tournament_divisions: [{ id: 'division-1', name: 'Open', entry_fee: 350, entries_close_at: divisionClose }], event_registrations: [entry] } });
    for (const action of ['quote', 'checkout']) {
      const response = await app.call({ mode: 'pay', action, agreed: true, acceptedTotal: 367.5, attemptId: '11111111-1111-1111-1111-111111111111' });
      assert.equal(response.status, 400);
      assert.match(response.body.error, /Payments have closed/);
    }
    assert.equal(app.writes.length, 0);
    assert.equal(app.gatewayCalls.length, 0);
  }
});
test('mixed division payment rules limit discovery but reject a closed selection before checkout', async () => {
  for (const eventDefault of [true, false]) {
    const divisions = [
      { id: 'division-1', name: 'Ladies Open', entry_fee: 350, allow_payments_after_close: eventDefault ? false : null },
      { id: 'division-2', name: 'Mixed', entry_fee: 200, allow_payments_after_close: eventDefault ? null : true },
    ];
    const app = server({ gateway: true, tables: {
      calendar: { id: 1, is_manual: true, registration_closes_at: '2000-01-01', allow_payments_after_close: eventDefault },
      tournament_divisions: divisions,
      event_registrations: divisions.map(d => ({ id: 'entry-' + d.id, email: 'player@example.com', full_name: 'Player',
        division_id: d.id, division: d.name, payment_status: 'pending', status: 'registered' })),
    } });
    for (const divisionIds of [[], ['division-2']]) {
      const result = await app.call({ mode: 'pay', divisionIds });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.deepEqual(result.body.quote.entries.map(row => row.division), ['Mixed']);
      assert.equal(result.body.quote.total, 210);
    }
    for (const divisionIds of [['division-1'], ['division-1', 'division-2'], []]) {
      const result = await app.call({ action: 'checkout', mode: 'pay', divisionIds, agreed: true, acceptedTotal: 210 });
      assert.match(result.body.error, /Payments have closed/);
    }
    assert.match((await app.call({ divisionIds: ['division-2'] })).body.error, /Registration has closed/);
    assert.equal(app.writes.length, 0);
    assert.equal(app.gatewayCalls.length, 0);
  }
});

test('late-payment switch leaves pre-deadline payments and a later division override available', async () => {
  const entry = { id: 'existing', email: 'player@example.com', full_name: 'Test player', division_id: 'division-1', division: 'Open', payment_status: 'pending', status: 'registered' };
  for (const [eventClose, divisionClose] of [['2099-01-01', null], ['2000-01-01', '2099-01-01']]) {
    const app = server({ tables: { calendar: { id: 1, is_manual: true, registration_closes_at: eventClose, allow_payments_after_close: false }, tournament_divisions: [{ id: 'division-1', name: 'Open', entry_fee: 350, entries_close_at: divisionClose }], event_registrations: [entry] } });
    assert.equal((await app.call({ mode: 'pay' })).status, 200);
  }
});
test('checkout reference cannot resume another player or event payment',async()=>{
 for(const patch of [{player_id:99},{event_id:99},{metadata:{registrant_email:'foreign@example.com'}}]){
  const payment={player_id:3,event_id:1,status:'processing',amount:367.5,is_test:false,metadata:{registrant_email:'player@example.com',native_authorization_url:'https://checkout.paystack.com/foreign'},...patch};
  const app=server({gateway:true,tables:{payments:payment}});
  const r=await app.call({action:'checkout',agreed:true,acceptedTotal:367.5,attemptId:'00000000-0000-0000-0000-000000000001'});
  assert.equal(r.status,400);assert.match(r.body.error,/another account/);assert.equal(app.gatewayCalls.length,0);
 }
});
test('completed own checkout remains resumable after licence ledger split',async()=>{
 const app=server({gateway:true,tables:{payments:{player_id:3,event_id:1,status:'success',amount:350,is_test:false,metadata:{registrant_email:'player@example.com',split_recorded:true,covers:[]}}}});
 const r=await app.call({action:'checkout',agreed:true,acceptedTotal:367.5,attemptId:'00000000-0000-0000-0000-000000000001'});
 assert.equal(r.status,200);assert.equal(r.body.registered,true);assert.equal(app.gatewayCalls.length,0);assert.equal(app.writes.length,0);
});

test('register now pay later requires the event setting and saves without a gateway or email', async () => {
  const denied = server();
  assert.equal((await denied.call({ paymentIntent: 'reserve' })).status, 400);
  assert.equal(denied.writes.length, 0);
  const app = server({ tables: { calendar: { id: 1, is_manual: true, start_date: '2099-01-01', payment_method: 'platform', weekly_payment_policy: 'allow_reserve' }, tournament_divisions: [{ id: 'division-1', name: 'Open', entry_fee: 350, license_required: true }] } });
  const result = await app.call({ action: 'checkout', paymentIntent: 'reserve', agreed: true, acceptedTotal: 367.5, attemptId: '00000000-0000-4000-8000-000000000207' });
  assert.equal(result.status, 200); assert.equal(result.body.registered, true); assert.equal(result.body.paymentPending, true);
  assert.equal(app.gatewayCalls.length, 0); assert.equal(app.emails.length, 0);
  const save = app.rpcCalls.find(call => call.name === 'register_event_pay_later'); assert.ok(save);
  assert.equal(save.args.p_rows[0].payment_status, 'pending');
});
test('free deferred entries are paid only when there is no outstanding licence obligation', async () => {
  for (const licenseRequired of [false, true]) {
    const app = server({ tables: { calendar: { id: 1, is_manual: true, payment_method: 'platform', weekly_payment_policy: 'allow_reserve' }, tournament_divisions: [{ id: 'division-1', name: 'Open', entry_fee: 0, license_required: licenseRequired }] } });
    const result = await app.call({ action: 'checkout', paymentIntent: 'reserve', agreed: true, acceptedTotal: 0, attemptId: '00000000-0000-4000-8000-000000000208' });
    assert.equal(result.status, 200); assert.equal(result.body.paymentPending, licenseRequired);
    assert.equal(app.rpcCalls.find(call => call.name === 'register_event_pay_later').args.p_rows[0].payment_status, licenseRequired ? 'pending' : 'paid');
    assert.equal(app.gatewayCalls.length, 0); assert.equal(app.emails.length, 0);
  }
});

for (const payForPartner of [true, false]) {
  test(`payment-only saves a named partner without an entry when the payer ${payForPartner ? 'covers both fees' : 'covers only their fee'}`, async () => {
    const partner = { id: 4, name: 'Named partner', email: 'partner@example.com' };
    const app = server({
      tables: { event_registrations: [{
        id: 'existing', email: 'player@example.com', division_id: 'division-1', division: 'Open',
        full_name: 'Test player', partner_name: partner.name, partner_email: partner.email,
        payment_status: 'pending', status: 'registered',
      }] },
      rpc: name => name === 'find_registration_partner' ? [partner] : [],
      gateway: true,
    });
    const result = await app.call({
      mode: 'pay', payForPartner, action: 'checkout', agreed: true, acceptedTotal: payForPartner ? 735 : 367.5,
      attemptId: '11111111-1111-4111-8111-111111111111',
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.quote.entries[0].playerCount, payForPartner ? 2 : 1);
    assert.equal(app.gatewayCalls.length, 1);
    const metadata = app.rpcCalls.find(call => call.name === 'prepare_native_checkout_payment').args.p_metadata;
    assert.deepEqual(Array.from(metadata.covers, cover => cover.email), payForPartner ? ['player@example.com', partner.email] : ['player@example.com']);
    assert.equal(metadata.registration_rows.length, 1);
    assert.equal(metadata.registration_rows[0].email, partner.email);
    assert.equal(metadata.registration_rows[0].partner_email, 'player@example.com');
    assert.equal(metadata.registration_rows[0].payment_status, 'pending');
  });
}

test('linking two already-paid entries uses the team RPC without starting checkout', async () => {
  const partner = { id: 4, name: 'Named partner', email: 'partner@example.com' };
  const entries = [
    { id: 'own-entry', email: 'player@example.com', division_id: 'division-1', division: 'Open',
      full_name: 'Test player', payment_status: 'paid', status: 'registered' },
    { id: 'partner-entry', email: partner.email, division_id: 'division-1', division: 'Open',
      full_name: partner.name, payment_status: 'paid', status: 'registered' },
  ];
  const app = server({
    tables: { event_registrations: entries },
    rpc: name => name === 'find_registration_partner' ? [partner] : name === 'get_event_registrations_for_matching' ? entries : [],
  });
  const result = await app.call({
    action: 'checkout', agreed: true, acceptedTotal: 0, attemptId: '11111111-1111-4111-8111-111111111111',
    selections: [{ divisionId: 'division-1', partnerEmail: partner.email, payForPartner: true }],
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.registered, true);
  assert.equal(result.body.paymentPending, false);
  const link = app.rpcCalls.find(call => call.name === 'manage_registration_team');
  assert.equal(link.args.p_action, 'link_paid');
  assert.equal(link.args.p_registration_id, 'own-entry');
  assert.equal(link.args.p_other_registration_id, 'partner-entry');
  assert.equal(app.writes.length, 0);
  assert.equal(app.gatewayCalls.length, 0);
});
