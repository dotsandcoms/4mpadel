const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(name, supabase, dependencies = {}) {
  const exports = {};
  const source = fs.readFileSync('src/lib/' + name + '.ts', 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const publicUrl = value => /^https:\/\//.test(value ?? '') ? value : null;
  vm.runInNewContext(compiled, {
    exports, require: id => ({
      './clubs': { publicUrl, publicPhoto: publicUrl },
      './event-rules': { plainText: value => value ?? '' },
      './supabase': { supabase },
      ...(name === 'organisation-workspace' ? { './organisation-profile-details': load('organisation-profile-details', supabase) } : {}),
      ...(name === 'organisation-workspace' ? { './event-publication': load('event-publication', supabase) } : {}),
      ...dependencies,
    })[id],
  });
  return exports;
}

test('the switcher uses exact account memberships and enables changes only for the right roles', async () => {
  const members = [
    { organisation_id: 'first', user_email: 'Player@EXAMPLE.test', role: 'member' },
    { organisation_id: 'first', user_email: 'player@example.test', role: 'owner' },
    { organisation_id: 'second', user_email: 'player@example.test', role: 'member' },
    { organisation_id: 'pending', user_email: 'player@example.test', role: 'admin' },
    { organisation_id: 'other', user_email: 'another@example.test', role: 'admin' },
  ];
  const organisations = ['first', 'second', 'pending', 'other'].map(id => ({
    id, status: id === 'pending' ? 'pending' : 'approved',
  }));
  const supabase = {
    from(table) {
      if (table === 'organisation_members') return {
        select() { return this; }, ilike() { return this; },
        abortSignal: async () => ({ data: members }),
      };
      return {
        select() { return this; }, order() { return this; },
        in(field, ids) { assert.equal(field, 'id'); this.ids = new Set(ids); return this; },
        abortSignal() { return Promise.resolve({ data: organisations.filter(org => this.ids.has(org.id)) }); },
      };
    },
  };
  const { fetchMyOrganisations } = load('organisation-workspace', supabase);
  const results = await fetchMyOrganisations('player@example.test', new AbortController().signal);
  assert.deepEqual(Array.from(results, row => [row.id, row.role, row.canEdit, row.canCreate]), [
    ['first', 'owner', true, true], ['second', 'member', false, false], ['pending', 'admin', true, false],
  ]);
});

test('dates and cutoffs use South African time and invalid or duplicate divisions are rejected', () => {
  const { newOrganisationEvent, newDivision, validateEventStep, organisationEventPayload } = load('organisation-event-builder', {});
  const event = Object.assign(newOrganisationEvent('full'), {
    title: 'Cup', venue: 'Fixture Venue', start: '2027-02-30', closeDate: '2027-02-27',
  });
  assert.match(validateEventStep(event, 0), /valid start date/);
  event.start = '2027-02-28';
  assert.equal(validateEventStep(event, 0), null);
  assert.equal(organisationEventPayload(event).registration_closes_at, '2027-02-27T15:00:00.000Z');
  event.divisions = [{ ...newDivision('one', 'full'), name: 'Open' }, { ...newDivision('two', 'full'), name: ' open ' }];
  assert.match(validateEventStep(event, 1), /different name/);
});

test('the event payload preserves the chosen club while supporting a manual venue', () => {
  const { newOrganisationEvent, organisationEventPayload } = load('organisation-event-builder', {});
  const draft = Object.assign(newOrganisationEvent('full'), {
    start: '2027-02-28', closeDate: '2027-02-27', venue: 'Kelvin Country Club',
    clubId: 'selected-club', city: 'Sandton', address: 'Club Road',
  });
  const chosen = organisationEventPayload(draft);
  assert.equal(chosen.club_id, 'selected-club');
  assert.equal(chosen.venue, 'Kelvin Country Club');
  assert.equal(chosen.city, 'Sandton');
  assert.equal(chosen.address, 'Club Road');
  assert.equal(organisationEventPayload({ ...draft, venue: 'Temporary venue', clubId: null }).club_id, null);
});
test('quick events save one social division and display the returned database state', async () => {
  const calls = [];
  const api = load('organisation-event-builder', {
    rpc: async (name, params) => {
      calls.push({ name, params });
      return { data: { id: 20, visible: false, status: 'approved' } };
    },
  });
  const event = Object.assign(api.newOrganisationEvent('quick'), {
    title: 'Social Play', venue: 'Fixture Venue', start: '2027-03-02', closeDate: '2027-03-01',
    startTime: '09:00', endTime: '12:00', payment: 'free',
    requireCode: true, accessCode: 'PAIR-2027',
  });
  assert.equal(api.validateEventStep(event, 1), null);
  const result = await api.createOrganisationEvent('organisation', 'request', event);
  assert.equal(calls[0].name, 'create_organisation_calendar_event');
  assert.equal(calls[0].params.p_event.is_quick_event, true);
  assert.equal(calls[0].params.p_event.entry_fee, 0);
  assert.equal(calls[0].params.p_divisions.length, 1);
  assert.equal(calls[0].params.p_divisions[0].entry_limit, 8);
  assert.equal(calls[0].params.p_access_code, 'PAIR-2027');
  assert.deepEqual({ ...result }, { id: 20, visible: false, status: 'approved' });
});

test('Quick Events match the portal choices and carry additional fields through to the save payload', () => {
  const app = load('organisation-event-builder', {});
  assert.deepEqual(Array.from(app.quickEventSteps), ['Event details', 'Event setup', 'Media & prizes', 'Additional info', 'Review & create']);
  assert.deepEqual(Array.from(app.quickFormats), ['TBC', 'Americano', 'Mexicano', 'King of the Court', 'Knockout', 'Round Robin', 'Free Play']);
  assert.deepEqual(Array.from(app.quickEntryOptions, option => option.name), ['Partner', 'Solo', 'Either']);
  assert.deepEqual(Array.from(app.quickPaymentMethods, option => option.name), ['4M Event Manager', 'EFT', 'External link', 'Free entry']);
  assert.deepEqual(Array.from(app.quickCourtTypes), ['Indoor', 'Outdoor', 'Mixed', 'Panoramic']);
  const quick = app.newOrganisationEvent('quick', { contact_email: 'events@example.test', contact_phone: '0112345678' });
  assert.equal(quick.partner, 'Required');
  assert.equal(quick.payment, 'platform');
  assert.equal(quick.divisions[0].name, 'Open');
  assert.equal(quick.divisions[0].format, 'TBC');
  assert.equal(quick.courtType, 'Indoor');
  assert.equal(quick.courts, '1');
  assert.equal(quick.contactEmail, 'events@example.test');
  assert.match(app.validateEventStep(quick, 1), /price per player/);
  quick.divisions[0].fee = '0';
  assert.equal(app.validateEventStep(quick, 1), null);
  Object.assign(quick, {
    title: 'Weekend Padel', venue: 'Example Club', courtType: 'Panoramic', capacity: '20', courts: '4',
    start: '2027-02-28', startTime: '09:00', endTime: '12:00', closeDate: '2027-02-27',
    contactPerson: 'Event Coordinator', contactPhone: '0102345678', description: 'Weekend social',
    rules: 'Arrive ten minutes early', sponsor: 'https://example.test/sponsor.jpg', prize: '550',
    payment: 'eft', bank: 'Test Bank', accountNumber: '000123', reference: 'Use your team name',
    requireCode: true, accessCode: 'Social 2027!',
  });
  assert.equal(app.validateEventStep(quick, 0), null);
  assert.equal(app.validateEventStep(quick, 1), null);
  assert.equal(app.validateEventStep({ ...quick, accessCode: 'short' }, 1), 'Use an access code of 6–64 characters.');
  assert.equal(app.validateEventStep(quick, 2), null);
  assert.equal(app.validateEventStep(quick, 3), null);
  const payload = app.organisationEventPayload(quick);
  assert.equal(payload.indoor_outdoor, 'Panoramic');
  assert.equal(payload.courts_count, 4);
  assert.equal(payload.max_players, 20);
  assert.equal(payload.payment_account_number, '000123');
  assert.equal(payload.payment_account_name, null);
  assert.equal(payload.entry_fee, 0);
  assert.equal(payload.contact_details, 'Event Coordinator');
  assert.equal(payload.organiser_phone, '0102345678');
  assert.equal(payload.organiser_email, 'events@example.test');
  assert.equal(payload.description, 'Weekend social');
  assert.equal(payload.rules_regs, 'Arrive ten minutes early');
  assert.deepEqual(Array.from(payload.sponsor_logos), ['https://example.test/sponsor.jpg']);
  assert.equal(payload.prize_money_total, 550);
});
test('profile saves patch only changed fields and keep the write scoped to the selected organisation', async () => {
  let patch, organisation;
  const row = { id: 'one', name: 'Padel centre', about: 'Welcome', website_url: 'https://example.test',
    role: 'admin', logo_url: 'https://example.test/logo.png', cover_image_url: 'https://example.test/cover.jpg' };
  const { organisationInfo, saveOrganisationInfo } = load('organisation-workspace', {
    from: () => ({
      update(values) { patch = values; return this; },
      eq(field, id) { assert.equal(field, 'id'); organisation = id; return this; },
      select() { return this; },
      maybeSingle: async () => ({ data: { ...row, ...patch } }),
    }),
  });
  const info = organisationInfo(row);
  await assert.rejects(saveOrganisationInfo(row, { ...info, logo_url: 'file:///photos/logo' }), /Choose the image again/);
  await saveOrganisationInfo(row, { ...info, name: 'New Padel Centre' });
  assert.equal(organisation, 'one');
  assert.deepEqual({ ...patch }, { name: 'New Padel Centre' });
  const cover = 'https://example.test/new-cover.jpg';
  const saved = await saveOrganisationInfo(row, { ...info, cover_image_url: cover });
  assert.deepEqual({ ...patch }, { cover_image_url: cover });
  assert.equal(saved.logo_url, row.logo_url);
  assert.equal(saved.cover_image_url, cover);
});

test('organisation contacts, social links and sponsor logos share the existing profile data', async () => {
  const existingSponsor = { name: 'Title sponsor', logo_url: 'https://example.test/title.png', tier: 'title' };
  const org = {
    id: 'org', name: 'Padel Centre', website_url: 'https://example.test/',
    contact_email: 'team@example.test', contact_phone: '011 123 4567',
    whatsapp_number: '076 123 4567', socials: { instagram: 'https://instagram.com/padelcentre', linkedin: 'https://example.test/club' },
    sponsors: [existingSponsor],
  };
  const patches = [];
  const { organisationInfo, saveOrganisationInfo } = load('organisation-workspace', {
    from(table) {
      assert.equal(table, 'organisations');
      return {
        update(patch) { patches.push(JSON.parse(JSON.stringify(patch))); return this; },
        eq(key, value) { assert.equal(key, 'id'); assert.equal(value, 'org'); return this; },
        select() { return this; },
        async maybeSingle() { return { data: { ...org, ...patches.at(-1) } }; },
      };
    },
  });
  const info = organisationInfo(org);
  await assert.rejects(saveOrganisationInfo(org, { ...info, socials: { ...info.socials, facebook: 'javascript:void(0)' } }), /complete Facebook link/);
  await assert.rejects(saveOrganisationInfo(org, { ...info, whatsapp_number: 'hello' }), /valid WhatsApp number/);
  const saved = await saveOrganisationInfo(org, {
    ...info, whatsapp_number: '082 345 6789',
    socials: { ...info.socials, instagram: '', facebook: 'https://facebook.com/padelcentre' },
    sponsors: [...info.sponsors, { logo_url: 'https://example.test/new-sponsor.png' }],
  });
  assert.deepEqual(patches, [{
    whatsapp_number: '082 345 6789',
    socials: { linkedin: 'https://example.test/club', facebook: 'https://facebook.com/padelcentre' },
    sponsors: [existingSponsor, { logo_url: 'https://example.test/new-sponsor.png' }],
  }]);
  const { organisationProfileDetails } = load('organisation-profile-details', {});
  const details = organisationProfileDetails(saved);
  assert.deepEqual(Array.from(details.contact, link => link.url), [
    'mailto:team@example.test', 'tel:0111234567', 'https://wa.me/27823456789', 'https://example.test/',
  ]);
  assert.deepEqual(Array.from(details.socialLinks, link => link.label), ['Facebook']);
  assert.deepEqual(Array.from(details.sponsors, sponsor => sponsor.logo), ['https://example.test/title.png', 'https://example.test/new-sponsor.png']);
});

test('an existing Quick Event can be renamed without rewriting legacy fields, divisions or its access code', () => {
  const builder = load('organisation-event-builder', {});
  const editor = load('organisation-event-editor', {}, { './organisation-event-builder': builder });
  const event = { id: 21, event_name: 'Existing event', is_quick_event: true, is_visible: false,
    sanction_status: 'pending', registration_access: 'code', sponsor_logos: ['https://example.test/first.png', 'https://example.test/second.png'] };
  const divisions = [{ id: 'division-one', name: 'Open' }];
  const initial = editor.managedEventDraft(event, divisions);
  const editing = { event, initial, divisions, canApprove: false };
  const draft = { ...initial, title: 'Friday padel' };
  const { patch, expected, divisions: changes, access } = editor.managedEventChanges(editing, draft, null);
  assert.deepEqual({ ...patch }, { event_name: 'Friday padel' });
  assert.deepEqual({ ...expected }, { event_name: 'Existing event' });
  assert.equal(changes.length, 0);
  assert.equal(access, null);
  assert.equal(editor.validateManagedEvent(editing, draft, false), null);
  assert.equal(editor.canPublishManagedEvent(editing), false);
  assert.equal(editor.canPublishManagedEvent({ ...editing, canApprove: true }), true);
  const updated = editor.managedEventChanges(editing, { ...draft, sponsor: '' }, null);
  assert.deepEqual(Array.from(updated.patch.sponsor_logos), ['https://example.test/second.png']);
});

test('Full Event drafts send the portal settings and keep visibility separate from registration dates', async () => {
  const calls = [];
  const app = load('organisation-event-builder', { rpc: async (name, params) => {
    calls.push(params);
    return { data: { id: 571, slug: 'friday-night-lights', visible: false, status: 'approved' } };
  } });
  const event = Object.assign(app.newOrganisationEvent('full'), {
    title: 'Friday night lights', start: '2027-01-21', openDate: '2026-12-21', openTime: '09:00',
    closeDate: '2027-01-18', closeTime: '17:00', venue: 'Fixture club', capacity: '16',
    tier: 'Gold', points: '1000', eventPoster: 'https://example.test/poster.png', allowLatePayment: false,
  });
  event.divisions[0] = { ...event.divisions[0], name: 'Open', fee: '421', closeDate: '2027-01-17', closeTime: '16:00' };
  const result = await app.createOrganisationEvent('organisation', 'unique-request', event, false);
  const { p_event: details, p_divisions: divisions } = calls[0];
  assert.equal(details.is_visible, false);
  assert.equal(details.registration_opens_at, '2026-12-21T07:00:00.000Z');
  assert.equal(details.sapa_status, 'Gold');
  assert.equal(details.points, 1000);
  assert.equal(details.allow_payments_after_close, false);
  assert.equal(details.poster_image_url, 'https://example.test/poster.png');
  assert.equal(details.max_teams_capacity, 16);
  assert.equal(divisions[0].entries_close_at, '2027-01-17T14:00:00.000Z');
  assert.equal(result.slug, 'friday-night-lights');
  assert.equal(app.defaultRegistrationOpen('2027-03-31'), '2027-02-28');
  assert.equal(app.titleEventSlug('Friday night lights', 'quick', '2027-01-21'), 'friday-night-lights-2027-01-21');
});

test('old calendar links resolve to the same manual event and hidden imports stay unavailable', async () => {
  const event = { id: 571, slug: 'friday-night-lights', is_manual: true, is_visible: false };
  const calls = [];
  const { fetchEvent } = load('events', {
    from: () => ({
      select() { return this; },
      or(filter) { assert.equal(filter, 'sanction_status.eq.approved,sanction_status.is.null'); return this; },
      eq(field, value) { this.lookup = [field, value]; return this; },
      async maybeSingle() {
        calls.push(this.lookup);
        const [field, value] = this.lookup;
        if (field === 'id' && value === 571) return { data: event };
        if (field === 'id' && value === 572) return { data: { ...event, is_manual: false } };
        return { data: null };
      },
    }),
    rpc: async (name, params) => {
      assert.equal(name, 'resolve_calendar_slug_alias');
      assert.equal(params.p_slug, 'test-event');
      return { data: 571 };
    },
  }, { './analytics': {}, './home': {}, './event-draws': {} });
  assert.equal(await fetchEvent('test-event'), event);
  assert.deepEqual(calls, [['slug', 'test-event'], ['id', 571]]);
  await assert.rejects(fetchEvent('572'), /no longer available/);
});

test('an approved event is labelled hidden until published', () => {
  const { organisationEventState } = load('organisation-workspace', {});
  assert.equal(organisationEventState({ sanction_status: 'approved', is_visible: false }), 'Approved · Hidden');
  assert.equal(organisationEventState({ sanction_status: 'approved', is_visible: true }), 'Published');
  assert.equal(organisationEventState({ sanction_status: 'pending', is_visible: false }), 'Pending approval');
});
