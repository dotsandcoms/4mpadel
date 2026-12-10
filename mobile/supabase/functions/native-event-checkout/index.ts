// Native adapter for website ManualEventRegistration.jsx. Paystack confirmation
// remains owned by the existing confirm-manual-payment and webhook functions.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { nativeAppReference, nativePaystackReference, nativeCheckoutReturn, nativeCheckoutDetailsMatch } from './references.mjs';
import { paidStagingCheckout, stagingCheckoutContact, isStagingEntryCart, stagingGatewayReference } from './staging-checkout.mjs';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const money = (value: unknown) => Math.round(Number(value || 0) * 100) / 100;
const norm = (value: unknown) => String(value || '').trim().toLowerCase();
const fail = (message: string) => { throw new Error(message); };
const checked = async (query: any) => { const { data, error } = await query; if (error) throw new Error(error.message); return data; };
const feeFor = (event: any, division: any) => event.early_bird_ends_at && new Date(event.early_bird_ends_at).getTime() > Date.now()
  && event.early_bird_fee != null && event.early_bird_fee !== '' && Number(event.early_bird_fee) >= 0
  ? Number(event.early_bird_fee) : Number(division.entry_fee ?? event.entry_fee ?? 0);

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  let staging: ReturnType<typeof paidStagingCheckout>;
  try {
    staging = paidStagingCheckout((key: string) => Deno.env.get(key));
  } catch {
    return json({ error: 'Test event checkout is unavailable.' }, 503);
  }
  if (req.method === 'GET' && new URL(req.url).pathname.endsWith('/native-event-checkout/return')) {
    try {
      const params = new URL(req.url).searchParams;
      if (staging) {
        const reference = params.get('reference');
        const trxref = params.get('trxref');
        if (params.get('event_id') !== String(staging.eventId) || params.has('mode')
          || !stagingGatewayReference.test(reference || trxref || '') || (reference && trxref && reference !== trxref)) {
          return json({ error: 'Invalid payment return.' }, 400);
        }
      }
      const target = await nativeCheckoutReturn(params, async (reference: string) => {
        const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
        const mapping = await checked(admin.rpc('resolve_native_checkout_reference', { p_reference: reference }));
        if (staging && !mapping?.app_reference?.startsWith(nativeAppReference(staging.payerId, ''))) return null;
        return mapping;
      });
      if (!target) return json({ error: 'Invalid payment return.' }, 400);
      return new Response(null, { status: 302, headers: { Location: target.href, 'Cache-Control': 'no-store' } });
    } catch {
      return json({ error: 'Payment return is temporarily unavailable. Open your event entry to check the payment.' }, 503);
    }
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const auth = req.headers.get('Authorization') || '';
    const client = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } });
    const { data: { user }, error: authError } = await client.auth.getUser();
    if (authError || !user?.email) return json({ error: 'Sign in again to register.' }, 401);
    const email = norm(user.email);
    const input = await req.json();
    // Same super-admin identities as website useAdminPermissions.js. Never let
    // arbitrary players turn test gateway payments into real paid entries.
    const testAdmins = ['bradein@dotsandcoms.co.za', 'brad@dotsandcoms.co.za', 'admin@4mpadel.co.za', 'markstillerman@gmail.com'];
    if (staging) {
      if (user.id !== staging.payerId || !user.email_confirmed_at || Number(input.eventId) !== staging.eventId
        || input.isTest !== true || !['quote', 'checkout'].includes(input.action)
        || (input.mode != null && input.mode !== 'register') || input.paymentIntent === 'reserve') {
        return json({ error: 'Test checkout is limited to the designated event and payer.' }, 403);
      }
    } else if (input.isTest === true && !testAdmins.includes(email)) {
      fail('Test checkout is available to platform administrators only.');
    }
    const payOnly = input.mode === 'pay';
    const selections = Array.isArray(input.selections) ? input.selections : [];
    if (selections.length > 30 || new Set(selections.map((s: any) => s.divisionId)).size !== selections.length) fail('Choose each division once.');
    const selectionFor = (id: any) => selections.find((s: any) => s.divisionId === id);

    const eventId = Number(input.eventId);
    if (!Number.isSafeInteger(eventId) || eventId <= 0) fail('Choose a valid event.');
    const event = await checked(client.from('calendar').select('*').eq('id', eventId).maybeSingle());
    const stagingContact = staging && event ? stagingCheckoutContact(event) : null;
    if (staging && (!stagingContact || user.email !== email || !stagingContact(email))) fail('This test event is unavailable.');
    if (!event || event.is_visible === false || ![null, undefined, 'approved'].includes(event.sanction_status)) fail('This event is not available.');
    if (!event.is_manual) fail('This event uses RankedIn registration. Please register with the event organiser.');
    if (event.event_status === 'cancelled') fail('This event has been cancelled.');
    const reserving = input.paymentIntent === 'reserve';
    if (reserving && (payOnly || event.weekly_payment_policy !== 'allow_reserve')) fail('This event does not allow register now, pay later.');
    if (!payOnly && event.registration_opens_at && new Date(event.registration_opens_at).getTime() > Date.now()) fail('Registration has not opened yet.');
    if (!payOnly && event.registration_closes_at && new Date(event.registration_closes_at).getTime() <= Date.now()) fail('Registration has closed.');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date());
    if (!payOnly && String(event.end_date || event.start_date || '9999').slice(0, 10) < today) fail('This event has finished.');
    if (!payOnly && event.registration_access === 'code') {
      if (!input.accessGrantId || !await checked(client.rpc('event_access_grant_valid', { p_event_id: eventId, p_grant_id: input.accessGrantId }))) fail('Enter the event access code before registering.');
    }
    const profile = await checked(client.from('players').select('id, name, email, contact_number, license_type, paid_registration, temporary_licenses(event_id,event_date)')
      .ilike('email', email).maybeSingle());
    if (staging && profile?.email !== email) fail('This test payer profile is unavailable.');
    if (!profile?.name || !profile.contact_number) fail('Add your name and phone number to your profile before registering.');
    const mine = await checked(client.from('event_registrations').select('*').eq('event_id', eventId).ilike('email', email).neq('status', 'withdrawn'));
    const createdPartners = payOnly ? await checked(client.from('event_registrations').select('*').eq('event_id', eventId).ilike('registered_by', email).neq('email', email).neq('status', 'withdrawn')) : [];
    const linkedPartner = (r: any) => r.partner_email ? createdPartners.find((p: any) => norm(p.email) === norm(r.partner_email) && norm(p.partner_email) === email && p.status !== 'withdrawn' && p.division_id === r.division_id) : undefined;
    const unpaid = (status: unknown) => ['pending', 'failed'].includes(norm(status));
    const payPartner = (r: any) => (selectionFor(r.division_id)?.payForPartner ?? input.payForPartner) === true || ((selectionFor(r.division_id)?.payForPartner ?? input.payForPartner) == null && !!linkedPartner(r) && unpaid(linkedPartner(r).payment_status));
    const payable = mine.filter((r: any) => norm(r.email) === email && r.status !== 'withdrawn' && (unpaid(r.payment_status) || (!!linkedPartner(r) && unpaid(linkedPartner(r).payment_status))));
    if (payOnly && !payable.length) fail('No outstanding entry payment found. Return to the event to refresh your entries.');
    const requestedPayIds = Array.isArray(input.divisionIds) && input.divisionIds.length ? input.divisionIds : selections.length ? selections.map((s: any) => s.divisionId) : null;
    if (payOnly && requestedPayIds && (new Set(requestedPayIds).size !== requestedPayIds.length || requestedPayIds.some((id: string) => !payable.some((r: any) => r.division_id === id)))) fail('Choose your own outstanding divisions.');
    const divisionIds = payOnly ? requestedPayIds || payable.map((r: any) => r.division_id) : selections.length ? selections.map((s: any) => s.divisionId) : Array.isArray(input.divisionIds) ? input.divisionIds : [];
    const divisions = event.is_weekly ? [{ id: null, name: 'Open', entry_fee: event.entry_fee, license_required: false }]
      : (await checked(client.from('tournament_divisions').select('*').eq('event_id', eventId).eq('is_active', true).in('id', Array.isArray(divisionIds) ? divisionIds : []))).filter((d: any) => divisionIds.includes(d.id));
    if (!divisions.length || (!event.is_weekly && divisions.length !== new Set(divisionIds).size)) fail('Choose valid active divisions.');
    for (const d of divisions) if (!payOnly && d.entries_close_at && new Date(d.entries_close_at).getTime() <= Date.now()) fail(`${d.name}: entries have closed.`);
    if (payOnly && event.allow_payments_after_close === false) {
      for (const d of divisions) {
        const closesAt = d.entries_close_at || event.registration_closes_at;
        if (closesAt && new Date(closesAt).getTime() <= Date.now()) fail('Payments have closed. Contact the organiser about your outstanding entry fees.');
      }
    }
    const eligibility = await checked(client.rpc('player_license_eligibility', { p_player_id: profile.id, p_event_id: eventId }));
    const hasLicence = eligibility?.full || eligibility?.temporary;
    const commerce = await checked(client.from('commerce_config').select('*').eq('id', 'default').maybeSingle());
    if (!commerce) fail('Pricing is unavailable. Please try again.');
    const licenseYear = Number(eligibility?.purchase_year || String(event.start_date).slice(0,4));
    const season = await checked(client.from('license_seasons').select('*').eq('year',licenseYear).maybeSingle());
    commerce.full_license_enabled = season?.sales_open === true;
    commerce.full_license_price = season?.price;

    const licenceCovers: any[] = [], licenceItems: any[] = [];
    const requireLicence = async (personEmail: string, name: string, active: boolean, choice: string | undefined, personId?: number) => {
      if (reserving || active || licenceCovers.some(c => c.email === personEmail)) return;
      if (!['full', 'temporary'].includes(choice || '')) fail(`Select a SAPA licence for ${name} before entering this division.`);
      const full = choice === 'full';
      if (full ? commerce.full_license_enabled !== true : commerce.temp_license_enabled !== true || event.allow_temporary_license === false) fail('That SAPA licence is not available for this event.');
      const personQuote = full ? await checked(client.rpc('full_license_quote', { p_player_id: personId, p_year: licenseYear })) : null;
      if (full && (!personId || !personQuote?.sales_open)) fail('Full licence pricing is unavailable for this player.');
      const price = Number(full ? personQuote.price : commerce.temp_license_price);
      if (!Number.isFinite(price) || price < 0) fail('Licence pricing is unavailable.');
      const amount = money(price + money(price * Math.min(100, Math.max(0, Number(commerce.license_fee_percent) || 0)) / 100));
      licenceCovers.push({ type: 'license', email: personEmail, license: choice, license_year: full ? licenseYear : null, event_id: eventId, license_amount: amount });
      licenceItems.push({ label: `${full ? 'Annual' : 'Temporary'} SAPA license — ${name}`, amount });
    };
    if (divisions.some((d: any) => d.license_required && (!payOnly || ((selectionFor(d.id)?.payForSelf ?? input.payForSelf) !== false && payable.some((r: any) => r.division_id === d.id && unpaid(r.payment_status)))))) await requireLicence(email, profile.name, !!hasLicence, input.licenseChoice, profile.id);
    const matching = await checked(client.rpc('get_event_registrations_for_matching', { p_event_id: eventId }));
    const active = (matching || []).filter((r: any) => r.status !== 'withdrawn');
    const sizes = ['Youth XS', 'Youth S', 'Youth M', 'Youth L', 'Youth XL', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'];
    if (!payOnly && event.collect_tshirt_size && !sizes.includes(input.tshirtSize)) fail('Select your T-shirt size.');
    const method = event.payment_method || (event.allow_payments === false ? 'free' : 'platform');
    if (reserving && method !== 'platform') fail('Use the organiser’s payment instructions for this event.');
    if (!['platform', 'free', 'eft', 'external'].includes(method)) fail('Contact the organiser to confirm the payment method.');
    const rows: any[] = [], covers: any[] = [], soloLinks: any[] = [], lineItems: any[] = [];
    const sponsorDetails = (value: any, existing: any = {}) => {
      const fields: Record<string, unknown> = { ...(existing.tshirt_logo_url !== undefined ? { tshirt_logo_url: existing.tshirt_logo_url } : {}), ...(existing.tshirt_sponsor_name !== undefined ? { tshirt_sponsor_name: existing.tshirt_sponsor_name } : {}) };
      if (!event.collect_tshirt_size) return fields;
      if (event.allow_tshirt_sponsor_name && value.tshirtSponsorName !== undefined) {
        if (typeof value.tshirtSponsorName !== 'string' || value.tshirtSponsorName.length > 80) fail('Sponsor names must be 80 characters or fewer.');
        fields.tshirt_sponsor_name = value.tshirtSponsorName.trim() || null;
      }
      if (event.allow_tshirt_logo_upload && value.tshirtLogoUrl !== undefined) {
        const logo = value.tshirtLogoUrl;
        if (typeof logo !== 'string') fail('Choose a valid sponsor logo.');
        if (logo && logo !== existing.tshirt_logo_url) {
          const prefix = `${url}/storage/v1/object/public/profile-pics/tshirt-logos/${eventId}/`;
          if (!logo.startsWith(prefix) || !/^[a-zA-Z0-9@._%-]+$/.test(logo.slice(prefix.length))) fail('Upload a logo for this event before continuing.');
        }
        fields.tshirt_logo_url = logo || null;
      }
      return fields;
    };
    const updateSponsor = (existing: any, value: any) => {
      const details = sponsorDetails(value, existing);
      if (!Object.keys(details).some(key => details[key] !== (existing[key] || null))) return;
      // Payment-only edits retain the original identity, pairing and payment state.
      rows.push({ ...existing, ...details });
    };

    const divisionFees: Record<string, number> = {};
    let base = 0;
    const partnerNames: string[] = [];
    const reviewEntries: any[] = [];
    for (const d of divisions) {
      const selection = selectionFor(d.id);
      const partnerEmail = payOnly ? '' : norm(selection?.partnerEmail ?? input.partnerEmail);
      const payForPartner = selection?.payForPartner ?? input.payForPartner;
      if (stagingContact && partnerEmail && !stagingContact(partnerEmail)) fail('Choose a fictional partner for this test event.');
      if (partnerEmail === email) fail('Choose a partner other than yourself.');
      let partner: any = null;
      if (partnerEmail) {
        const partners = await checked(client.rpc('find_registration_partner', { p_email: partnerEmail, p_event_id: eventId }));
        partner = (partners || []).find((p: any) => norm(p.email) === partnerEmail);
        if (!partner) fail('Search and select a registered partner.');
        partnerNames.push(partner.name);
        if (!payOnly && event.collect_tshirt_size && !sizes.includes(selection?.tshirtSize || input.partnerTshirtSize)) fail(`Select a T-shirt size for ${partner.name}.`);
      }
      const fee = feeFor(event, d);
      if (!Number.isFinite(fee) || fee < 0) fail('This division does not have a valid entry fee.');
      divisionFees[d.name] = fee;
      const selfReg = mine.find((r: any) => r.division === d.name);
      if (payOnly) {
        if (!selfReg || !payable.some((r: any) => r.id === selfReg.id)) fail('Your entry changed. Refresh payment review.');
        updateSponsor(selfReg, input);
        const sponsorPartner = linkedPartner(selfReg);
        if (sponsorPartner) updateSponsor(sponsorPartner, selection || { tshirtLogoUrl: input.partnerTshirtLogoUrl, tshirtSponsorName: input.partnerTshirtSponsorName });
        const paysOwnEntry = (selection?.payForSelf ?? input.payForSelf) !== false && unpaid(selfReg.payment_status) && fee > 0;
        if (paysOwnEntry) {
          base += fee; covers.push({ type: 'entry', email, division: d.name, event_id: eventId });
          lineItems.push({ label: `${d.name} — ${selfReg.full_name || profile.name}`, amount: fee });
        }
        const otherEmail = norm(selfReg.partner_email || sponsorPartner?.email);
        const other = sponsorPartner || active.find((r: any) => otherEmail && r.division === d.name && norm(r.email) === otherEmail);
        const paysPartnerEntry = !!otherEmail && payPartner(selfReg);
        const registrationClosesAt = d.entries_close_at || event.registration_closes_at;
        const savePendingPartner = !!otherEmail && !other && paysOwnEntry && method === 'platform'
          && (!['code', 'protected'].includes(event.registration_access) || !!input.accessGrantId)
          && (!event.registration_opens_at || new Date(event.registration_opens_at).getTime() <= Date.now())
          && (!registrationClosesAt || new Date(registrationClosesAt).getTime() > Date.now())
          && String(event.end_date || event.start_date || '9999').slice(0, 10) >= today;
        if (paysPartnerEntry || savePendingPartner) {
          if (otherEmail === email || (other?.partner_email && norm(other.partner_email) !== email)
            || active.some((r: any) => r.division === d.name && norm(r.partner_email) === otherEmail && norm(r.email) !== email)) {
            if (paysPartnerEntry) fail(`${d.name}: this partner pairing has changed. Refresh your entry.`);
            continue;
          }
          if (!other && method !== 'platform') fail(`${d.name}: your partner must have an existing entry before you can pay for them.`);
          if ((!other || unpaid(other.payment_status)) && fee > 0) {
            const partners = await checked(client.rpc('find_registration_partner', { p_email: otherEmail, p_event_id: eventId }));
            const partnerProfile = partners?.find((p: any) => norm(p.email) === otherEmail);
            if (!other && !partnerProfile) {
              if (paysPartnerEntry) fail(`${d.name}: choose a registered profile for your partner.`);
              continue;
            }
            const name = other?.full_name || partnerProfile?.name || selfReg.partner_name;
            if (paysPartnerEntry && d.license_required) await requireLicence(otherEmail, partnerProfile?.name || name, !!((partnerProfile?.license_type === 'full' && partnerProfile.paid_registration) || partnerProfile?.has_temp_license_for_event), selection?.licenseChoice, partnerProfile?.id);
            if (!other) {
              const tshirtSize = selection?.tshirtSize || input.partnerTshirtSize;
              if (paysPartnerEntry && event.collect_tshirt_size && !sizes.includes(tshirtSize)) fail(`Select a T-shirt size for ${name}.`);
              rows.push({
                event_id: eventId, division_id: d.id, division: d.name, email: otherEmail,
                full_name: name, partner_name: selfReg.full_name || profile.name, partner_email: email,
                registered_by: email, status: 'registered', payment_status: 'pending', payment_method: 'platform',
                tshirt_size: tshirtSize || null,
                ...sponsorDetails(selection || { tshirtLogoUrl: input.partnerTshirtLogoUrl, tshirtSponsorName: input.partnerTshirtSponsorName }),
                ...(input.accessGrantId ? { access_grant_id: input.accessGrantId } : {}),
              });
            }
            if (!paysPartnerEntry) continue;
            base += fee; covers.push({ type: 'entry', email: otherEmail, division: d.name, event_id: eventId });
            lineItems.push({ label: `${d.name} — ${name}`, amount: fee });
          }
        }
        // Sponsor edits are persisted by the shared finalizer only after payment.
        // Existing entries need no new rows unless their registration details changed.
        continue;
      }
      if (selfReg?.partner_email && norm(selfReg.partner_email) !== partnerEmail) {
        const oldPartner = active.find((r: any) => r.division === d.name && norm(r.email) === norm(selfReg.partner_email));
        if (selfReg.payment_status === 'paid' || oldPartner?.payment_status === 'paid') fail(`${d.name}: a paid pairing must be changed through Manage registration.`);
        if (oldPartner && norm(oldPartner.partner_email) === email) soloLinks.push({ id: oldPartner.id, email: oldPartner.email, division: d.name, partner_name: null, partner_email: null, partner_payment_status: null });
      }
      const partnerReg = partner ? active.find((r: any) => r.division === d.name && norm(r.email) === partnerEmail) : null;
      if (partnerReg?.partner_email && norm(partnerReg.partner_email) !== email) fail(`${partner.name} already has a partner in ${d.name}.`);
      const paidSelf = selfReg?.payment_status === 'paid';
      const paidPartner = partnerReg?.payment_status === 'paid';
      if (partner && payForPartner && !paidPartner && d.license_required) await requireLicence(partnerEmail, partner.name, !!((partner.license_type === 'full' && partner.paid_registration) || partner.has_temp_license_for_event), selection?.licenseChoice, partner.id);
      const entryRow = (person: any, other: any, existing: any, paid: boolean) => ({
        event_id: eventId, division_id: d.id, division: d.name, full_name: person.name,
        email: norm(person.email), phone: person.contact_number || null, partner_name: other?.name || null,
        partner_email: other ? norm(other.email) : null, payment_status: paid || (fee === 0 && (!reserving || !d.license_required || (norm(person.email) === email ? hasLicence : ((person.license_type === 'full' && person.paid_registration) || person.has_temp_license_for_event)))) ? 'paid' : 'pending',
        partner_payment_status: other ? 'pending' : null, payment_method: fee === 0 ? 'free' : method,
        status: 'registered', registered_by: existing?.registered_by || email,
        tshirt_size: norm(person.email) === email ? input.tshirtSize || existing?.tshirt_size || null : selection?.tshirtSize || input.partnerTshirtSize || existing?.tshirt_size || null,
        ...sponsorDetails(norm(person.email) === email ? input : selection || { tshirtLogoUrl: input.partnerTshirtLogoUrl, tshirtSponsorName: input.partnerTshirtSponsorName }, existing || {}),
        ...(input.accessGrantId ? { access_grant_id: input.accessGrantId } : {}),
      });
      rows.push(entryRow({ ...profile, email }, partner, selfReg, paidSelf));
      if (!paidSelf && fee > 0) {
        base += fee; covers.push({ type: 'entry', email, division: d.name, event_id: eventId });
        lineItems.push({ label: `${d.name} — ${profile.name}`, amount: fee });
      }
      reviewEntries.push({ id: selfReg?.id || d.id, divisionId: d.id, partnerEmail: partner?.email || null, division: d.name, playerName: profile.name, partnerName: partner?.name || null, paymentStatus: selfReg?.payment_status || 'pending', partnerPaymentStatus: partnerReg?.payment_status || null, playerCount: Number(!paidSelf) + Number(!!partner && payForPartner && !paidPartner), unitFee: fee, amount: money(fee * (Number(!paidSelf) + Number(!!partner && payForPartner && !paidPartner))) });
      if (partner) {
        if (partnerReg) soloLinks.push({ id: partnerReg.id, email: partnerEmail, division: d.name,
          partner_name: profile.name, partner_email: email, partner_payment_status: paidSelf ? 'paid' : 'pending' });
        else rows.push(entryRow(partner, { ...profile, email }, null, paidPartner));
        if (payForPartner && !paidPartner && fee > 0) {
          base += fee; covers.push({ type: 'entry', email: partnerEmail, division: d.name, event_id: eventId });
          lineItems.push({ label: `${d.name} — ${partner.name}`, amount: fee });
        }
      }
    }
    if (event.is_weekly && Number(event.max_teams_capacity) > 0 && !mine.length) {
      const count = active.filter((r: any) => !r.registered_by || norm(r.registered_by) === norm(r.email)).length;
      if (count >= Number(event.max_teams_capacity)) fail('This date is full. Choose another event.');
    }
    if (!payOnly && event.is_quick_event && Number(event.max_players) > 0) {
      const emails = new Set(active.map((r: any) => norm(r.email)));
      rows.forEach(r => emails.add(r.email));
      if (emails.size > Number(event.max_players)) fail('This event is full.');
    }
    if (payOnly && !covers.length && !licenceCovers.length) fail('No outstanding entry fees found. Return to the event to refresh your entries.');
    if (payOnly && licenceCovers.length) for (const r of payable) {
      if (divisionIds.includes(r.division_id) && divisionFees[r.division] === 0 && !rows.some(row => row.id === r.id)) rows.push(r);
    }
    covers.push(...licenceCovers);
    const percent = Math.min(100, Math.max(0, Number(commerce.event_fee_percent) || 0));
    const fee = money(base * percent / 100);
    const licenseTotal = money(licenceItems.reduce((sum, item) => sum + item.amount, 0));
    const total = money(base + fee + licenseTotal);
    if (staging && (!stagingContact || total <= 0 || soloLinks.length
      || !isStagingEntryCart({ eventId, payer: email, contact: stagingContact, rows, covers }))) {
      fail('Test checkout must cover every new fictional entry in the cart.');
    }
    const stagingAdmin = staging ? createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!) : null;
    if (stagingAdmin && stagingContact) {
      const roster = await checked(stagingAdmin.from('event_registrations').select('email,partner_email,is_test')
        .eq('event_id', eventId).limit(1000));
      if (!Array.isArray(roster) || roster.length >= 1000 || !roster.every(row => row.is_test === true
        && stagingContact(row.email) && (row.partner_email == null || stagingContact(row.partner_email)))) {
        fail('This test event has registrations outside the fictional roster.');
      }
    }
    lineItems.push(...licenceItems);
    if (fee) lineItems.push({ label: commerce.fee_label || 'Management fee', amount: fee });
    const quote = { allowPayLater: !payOnly && event.weekly_payment_policy === 'allow_reserve' && method === 'platform', paymentIntent: reserving ? 'reserve' : 'pay', licenseTotal, licenseItems: licenceItems, total, base: money(base), fee, feeLabel: commerce.fee_label || 'Management fee', lineItems,
      eventName: event.event_name, profileName: profile.name, partnerName: [...new Set(partnerNames)].join(', ') || null, method,
      mode: payOnly ? 'pay' : 'register', entries: payOnly ? payable.filter((r: any) => divisionIds.includes(r.division_id)).map((r: any) => ({ id: r.id, divisionId: r.division_id, partnerEmail: r.partner_email || linkedPartner(r)?.email || null, canCustomizePartner: !!linkedPartner(r), tshirtLogoUrl: r.tshirt_logo_url, tshirtSponsorName: r.tshirt_sponsor_name, partnerTshirtLogoUrl: linkedPartner(r)?.tshirt_logo_url, partnerTshirtSponsorName: linkedPartner(r)?.tshirt_sponsor_name, division: r.division, playerName: r.full_name, partnerName: r.partner_email ? r.partner_name || linkedPartner(r)?.full_name || null : null, paymentStatus: r.payment_status, partnerPaymentStatus: r.partner_email ? linkedPartner(r)?.payment_status || r.partner_payment_status || null : null, payForSelf: covers.some((c: any) => c.type === 'entry' && c.division === r.division && c.email === email), payForPartner: covers.some((c: any) => c.type === 'entry' && c.division === r.division && c.email === norm(r.partner_email || linkedPartner(r)?.email)), amount: money(covers.filter((c: any) => c.type === 'entry' && c.division === r.division).length * divisionFees[r.division]), playerCount: covers.filter((c: any) => c.type === 'entry' && c.division === r.division).length, unitFee: divisionFees[r.division] })) : reviewEntries,
      divisionNames: divisions.map((d: any) => d.name), isTest: input.isTest === true };
    if (input.action === 'quote') return json({ quote });
    if (input.action !== 'checkout') fail('Choose a valid registration action.');
    if (input.agreed !== true) fail('Accept the event rules and registration obligations.');
    if (money(input.acceptedTotal) !== total) return json({ error: 'The price changed. Review the updated total before continuing.', quote }, 409);
    const attemptPattern = staging ? /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/ : /^[a-f0-9-]{36}$/i;
    if (!attemptPattern.test(input.attemptId || '')) fail('Start a new checkout attempt.');
    if (method === 'free' && total > 0) fail('The organiser must correct this event’s free-entry pricing before registration.');
    if (licenceCovers.length && method !== 'platform') fail('SAPA licences require online payment. Purchase your licence before using the organiser’s payment method.');
    if (reserving) {
      await checked(client.rpc('register_event_pay_later', { p_rows: rows, p_solo_links: soloLinks }));
      return json({ registered: true, paymentPending: rows.some((row: any) => row.payment_status !== 'paid'), quote });
    }
    // Allocate capped division places before any gateway charge. The RPC leaves
    // unpaid entries available for payment retries or withdrawal after cancellation.
    // The staging receipt insert places its holds atomically. Re-running the preliminary
    // reservation on resume would detach those holds from the existing receipt.
    if (!staging && method === 'platform' && total > 0 && rows.length) {
      await checked(client.rpc('reserve_event_registration_places', { p_rows: rows, p_solo_links: soloLinks }));
    }
    if (payOnly && method !== 'platform') {
      if (rows.length) await checked(client.from('event_registrations').upsert(rows, { onConflict: 'event_id,email,division' }).select('id'));
      return json({ registered: true, paymentPending: total > 0, quote });
    }
    if (method !== 'platform' || total === 0) {
      if (!payOnly && total === 0 && rows.length === 1 && soloLinks.length === 1) {
        const [requested] = rows;
        const existing = mine.find((r: any) => r.division_id === requested.division_id
          && norm(r.email) === email && r.status === 'registered' && r.payment_status === 'paid');
        const partner = active.find((r: any) => r.id === soloLinks[0].id && r.division_id === requested.division_id
          && norm(r.email) === norm(requested.partner_email) && r.payment_status === 'paid');
        if (existing && partner && requested.division_id) {
          await checked(client.rpc('manage_registration_team', {
            p_action: 'link_paid', p_registration_id: existing.id, p_other_registration_id: partner.id,
            p_division_key: `id:${requested.division_id}`,
          }));
          return json({ registered: true, paymentPending: false, quote });
        }
      }
      // Use the authenticated client so the website's existing registration RLS applies.
      for (const link of soloLinks) await checked(client.from('event_registrations').update({ partner_name: link.partner_name, partner_email: link.partner_email }).eq('id', link.id));
      await checked(client.from('event_registrations').upsert(rows, { onConflict: 'event_id,email,division' }).select('id'));
      // Free/EFT/external entries never reach the Paystack confirmation handlers,
      // so they must send their own registration confirmation after persistence.
      // Existing active entries are excluded so ordinary checkout retries don't resend.
      const newRows = rows.filter((row: any) => !active.some((old: any) =>
        norm(old.email) === norm(row.email) && old.division === row.division));
      const testScope = Deno.env.get('PUSH_TEST_RECIPIENTS');
      const allowed = testScope === undefined ? null : testScope.split(',').map(norm).filter(Boolean);
      let emailFailed = false;
      for (const recipient of [...new Set(newRows.map((row: any) => norm(row.email)))]) {
        if (allowed && !allowed.includes(recipient)) continue;
        const entries = newRows.filter((row: any) => norm(row.email) === recipient);
        const paid = entries.every((row: any) => row.payment_status === 'paid');
        if (!paid) continue; // Entry confirmations are sent only after payment.
        const amountDue = entries.filter((row: any) => row.payment_status !== 'paid')
          .reduce((sum: number, row: any) => sum + (divisionFees[row.division] || 0), 0);
        try {
          const response = await fetch(`${url}/functions/v1/send-email`, {
            method: 'POST',
            headers: { Authorization: auth, apikey: Deno.env.get('SUPABASE_ANON_KEY')!, 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(15000),
            body: JSON.stringify({ to: recipient, template: 'event_registration', variables: {
              eventId, playerName: entries[0].full_name, eventName: event.event_name,
              division: entries.map((row: any) => row.division).join(', '),
              partnerName: [...new Set(entries.map((row: any) => row.partner_name).filter(Boolean))].join(', ') || 'TBD',
              eventDates: event.event_dates || '', venue: [event.venue, event.city].filter(Boolean).join(', '),
              paid, amountDue: `R ${money(amountDue).toFixed(2)}`, paymentMethod: total === 0 ? 'free' : method,
              externalPaymentUrl: event.external_payment_url || null,
              eventUrl: `https://4mpadel.co.za/calendar/${event.slug || eventId}`,
            } }),
          });
          if (!response.ok || (await response.json()).success !== true) throw new Error('Email delivery request failed');
        } catch {
          // Registration is already saved; an email failure must never undo it or
          // suggest that the player should register/pay a second time.
          emailFailed = true;
          console.error('[native-event-checkout] Registration saved but confirmation email failed.');
        }
      }
      return json({ registered: true, paymentPending: total > 0, quote,
        ...(emailFailed ? { emailWarning: 'Your entry is saved, but the confirmation email could not be sent.' } : {}) });
    }
    const secret = staging?.secret ?? Deno.env.get(input.isTest === true ? 'PAYSTACK_SECRET_KEY_TEST' : 'PAYSTACK_SECRET_KEY');
    if (!secret) fail('Checkout is not configured for this payment mode. Contact the organiser.');
    const admin = stagingAdmin ?? createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const reference = nativeAppReference(user.id, input.attemptId);
    // Keep resolving already-created references if named generation is disabled.
    const suggestedReference = !staging && Deno.env.get('NATIVE_NAMED_PAYSTACK_REFERENCES') === 'off'
      ? reference : nativePaystackReference(event);
    const eventUrl = `https://4mpadel.co.za/calendar/${event.slug || eventId}`;
    const metadata = { source: 'manual_event', is_test: input.isTest === true, event_id: eventId,
      event_name: event.event_name, is_weekly: !!event.is_weekly, series_id: event.series_id || null,
      registrant_email: email, registrant_name: profile.name, covers, line_items: lineItems,
      event_url: eventUrl, registration_rows: rows, solo_link_updates: soloLinks,
      division_names: quote.divisionNames.join(', '), primary_partner_name: [...new Set(partnerNames)].join(', ') || 'TBD',
      event_dates: event.event_dates || '', event_venue: [event.venue, event.city].filter(Boolean).join(', '),
      division_entry_fees: divisionFees, commerce, ...(staging ? { staging_payer_auth_id: user.id } : {}) };
    const saved = await checked(admin.rpc('prepare_native_checkout_payment', {
      p_app_reference: reference, p_gateway_reference: suggestedReference, p_player_id: profile.id,
      p_event_id: eventId, p_amount: total, p_is_test: input.isTest === true, p_metadata: metadata,
    }));
    if (!saved || saved.player_id !== profile.id || saved.event_id !== eventId || norm(saved.metadata?.registrant_email) !== email) {
      fail('This checkout belongs to another account. Start again.');
    }
    if (staging) {
      if (saved.is_test !== true || saved.metadata?.staging_payer_auth_id !== staging.payerId
        || saved.metadata?.organisation_paystack_required === true || !stagingGatewayReference.test(saved.reference)) {
        fail('This checkout attempt is outside the test event scope.');
      }
      const mapping = await checked(admin.rpc('resolve_native_checkout_reference', { p_reference: saved.reference }));
      if (mapping?.app_reference !== reference || mapping.gateway_reference !== saved.reference || Number(mapping.event_id) !== eventId) {
        fail('This checkout attempt is outside the test event scope.');
      }
    }
    if (saved.status === 'success') return json({ registered: true, quote });
    if (!nativeCheckoutDetailsMatch(saved, rows, covers, total, input.isTest === true)) fail('This checkout attempt has changed. Start again.');
    if (saved.metadata?.native_authorization_url) return json({ authorizationUrl: saved.metadata.native_authorization_url, reference, quote });
    if (event.paystack_subaccount_checkout === true || saved.metadata.organisation_paystack_required === true) {
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
      const routed = await fetch(`${url}/functions/v1/paystack-organisation-settlement`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'native_checkout', paymentId: saved.id, mode: payOnly ? 'pay' : 'register' }),
      });
      const checkout = await routed.json();
      if (!routed.ok || !checkout.authorizationUrl) fail(checkout.error || 'Could not start checkout. Please try again.');
      const authorizationUrl = await checked(admin.rpc('save_native_checkout_url', {
        p_reference: saved.reference, p_url: checkout.authorizationUrl,
      }));
      if (!authorizationUrl) fail('Could not save checkout. Please try again.');
      return json({ authorizationUrl, reference, quote });
    }
    const gatewayMetadata = staging ? { source: 'manual_event', reference: saved.reference, event_id: eventId, is_test: true } : saved.metadata;
    const gateway = await fetch('https://api.paystack.co/transaction/initialize', { method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, amount: Math.round(total * 100), currency: 'ZAR', reference: saved.reference,
        callback_url: `${url}/functions/v1/native-event-checkout/return?event_id=${eventId}${payOnly ? '&mode=pay' : ''}`, metadata: gatewayMetadata,
        channels: staging ? ['card'] : ['card', 'eft', 'bank_transfer', 'apple_pay'] }) });
    const result = await gateway.json();
    if (!gateway.ok || !result.status || !result.data?.authorization_url || result.data.reference !== saved.reference) {
      fail('Could not start checkout. Please try again.');
    }
    const authorizationUrl = await checked(admin.rpc('save_native_checkout_url', {
      p_reference: saved.reference, p_url: result.data.authorization_url,
    }));
    if (!authorizationUrl) fail('Could not save checkout. Please try again.');
    return json({ authorizationUrl, reference, quote });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Registration could not be completed.' }, 400);
  }
});
