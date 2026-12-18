import { randomUUID } from 'expo-crypto';
import {
  newOrganisationEvent, organisationDivisionPayload, organisationEventPayload, validateEventStep,
  type OrganisationEventDraft, type OrganisationEventSaveResult,
} from './organisation-event-builder';
import { supabase } from './supabase';

const eventFields = [
  'id', 'is_manual', 'is_quick_event', 'event_status', 'is_visible', 'sanction_status', 'federation_sanction_status',
  'registration_access', 'event_name', 'slug', 'registration_opens_at', 'start_date', 'end_date', 'event_dates', 'start_time', 'end_time',
  'registration_closes_at', 'venue', 'club_id', 'city', 'address', 'indoor_outdoor', 'courts_count', 'max_players',
  'payment_method', 'entry_fee', 'poster_image_url', 'allow_payments_after_close', 'allow_temporary_license', 'license_required_default',
  'max_teams_capacity', 'sapa_status', 'tournament_tag', 'organiser_badge_text', 'points', 'back_draw_options', 'early_bird_ends_at', 'early_bird_fee', 'partner_requirement', 'default_match_format', 'custom_image_url', 'sponsor_logos',
  'prize_money_total', 'description', 'contact_details', 'organiser_phone', 'organiser_email', 'rules_regs',
  'federation_id', 'scoring_point', 'external_payment_url', 'payment_bank_name', 'payment_account_name',
  'payment_account_number', 'payment_branch_code', 'payment_reference_note',
].join(',');
const divisionFields = 'id,name,format,gender,age_category,scoring_point,entry_limit,entry_fee,license_required,entries_close_at,suggested_level,details';
type SavedEvent = Partial<ReturnType<typeof organisationEventPayload>> & {
  id: number; event_status: string | null; is_visible: boolean | null;
  sanction_status: string | null; federation_sanction_status: string | null; registration_access: string | null;
};
type DivisionFields = Partial<ReturnType<typeof organisationDivisionPayload>>;
type SavedDivision = DivisionFields & { id: string };
type DivisionChange = { id: string; new?: true; patch: DivisionFields; expected: DivisionFields };
export type ManagedEvent = {
  event: SavedEvent; divisions: SavedDivision[]; initial: OrganisationEventDraft; canApprove: boolean;
};

const zone = 'Africa/Johannesburg';
const text = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';

function localParts(value?: string | null) {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return { date: '', time: '' };
  return {
    date: new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date),
    time: new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date),
  };
}

export function managedEventDraft(event: SavedEvent, divisions: SavedDivision[], firstDivisionKey = 'first'): OrganisationEventDraft {
  const draft = newOrganisationEvent(event.is_quick_event ? 'quick' : 'full');
  const deadline = localParts(event.registration_closes_at);
  const opens = localParts(event.registration_opens_at);
  const early = localParts(event.early_bird_ends_at);
  const first = divisions[0];
  return {
    ...draft,
    title: text(event.event_name), slug: text(event.slug), start: text(event.start_date), end: text(event.end_date),
    startTime: text(event.start_time).slice(0, 5), endTime: text(event.end_time).slice(0, 5),
    closeDate: deadline.date, closeTime: deadline.time, openDate: opens.date, openTime: opens.time || draft.openTime,
    earlyBirdDate: early.date, earlyBirdTime: early.time || draft.earlyBirdTime, earlyBirdFee: text(event.early_bird_fee),
    venue: text(event.venue), clubId: event.club_id ?? null, city: text(event.city), address: text(event.address),
    courtType: text(event.indoor_outdoor) || draft.courtType, courts: text(event.courts_count),
    capacity: text(event.is_quick_event ? event.max_players : event.max_teams_capacity) || draft.capacity,
    tier: text(event.sapa_status) || draft.tier, seriesTag: text(event.tournament_tag) || draft.seriesTag,
    badge: text(event.organiser_badge_text), points: text(event.points),
    allowLatePayment: event.allow_payments_after_close ?? draft.allowLatePayment,
    allowTemporaryLicense: event.allow_temporary_license ?? draft.allowTemporaryLicense,
    defaultLicense: event.license_required_default ?? draft.defaultLicense,
    backDraw: text(event.back_draw_options) || draft.backDraw, partner: event.partner_requirement || draft.partner,
    payment: event.payment_method || (Number(first?.entry_fee ?? event.entry_fee ?? 0) > 0 ? 'platform' : 'free'),
    externalUrl: text(event.external_payment_url), bank: text(event.payment_bank_name), accountName: text(event.payment_account_name),
    accountNumber: text(event.payment_account_number), branch: text(event.payment_branch_code), reference: text(event.payment_reference_note),
    requireCode: event.registration_access === 'code', poster: text(event.custom_image_url), eventPoster: text(event.poster_image_url), sponsor: text(event.sponsor_logos?.[0]),
    prize: text(event.prize_money_total), description: text(event.description), rules: text(event.rules_regs),
    contactPerson: text(event.contact_details), contactPhone: text(event.organiser_phone), contactEmail: text(event.organiser_email),
    federation: text(event.federation_id),
    divisions: divisions.length ? (event.is_quick_event ? divisions.slice(0, 1) : divisions).map(division => ({
      key: division.id, name: text(division.name), format: division.format || event.default_match_format || draft.divisions[0].format,
      gender: text(division.gender), age: text(division.age_category), scoring: division.scoring_point || event.scoring_point || 'golden',
      limit: text(division.entry_limit), fee: text(division.entry_fee ?? event.entry_fee), license: division.license_required === true,
      closeDate: localParts(division.entries_close_at).date, closeTime: localParts(division.entries_close_at).time,
      level: text(division.suggested_level), details: text(division.details),
    })) : [{ ...draft.divisions[0], key: firstDivisionKey, fee: text(event.entry_fee), format: event.default_match_format || draft.divisions[0].format }],
  };
}

export async function fetchManagedOrganisationEvent(orgId: string, eventId: number, signal: AbortSignal): Promise<ManagedEvent> {
  const { data: event, error } = await supabase.from('calendar').select(eventFields)
    .eq('id', eventId).eq('organisation_id', orgId).eq('is_manual', true).abortSignal(signal).maybeSingle().overrideTypes<SavedEvent, { merge: false }>();
  if (error || !event) throw new Error('This event couldn’t be opened for editing.');
  const { data: divisions, error: divisionError } = await supabase.from('tournament_divisions').select(divisionFields)
    .eq('event_id', eventId).is('cancelled_at', null).or('is_active.is.null,is_active.eq.true')
    .order('sort_order').order('id').abortSignal(signal);
  if (divisionError) throw new Error('The event divisions couldn’t load.');
  let canApprove = false;
  if (event.sanction_status === 'pending') {
    const { data } = await supabase.auth.getSession();
    const email = data.session?.user.email;
    if (email && !signal.aborted) {
      const { data: approved } = await supabase.rpc('is_super_admin', { user_email: email }).abortSignal(signal);
      canApprove = approved === true;
    }
  }
  return { event, divisions: divisions ?? [], initial: managedEventDraft(event, divisions ?? [], divisions?.length ? undefined : randomUUID()), canApprove };
}

function changedFields<T extends Record<string, unknown>>(before: T, after: T, saved: Partial<T>) {
  const patch: Partial<T> = {}, expected: Partial<T> = {};
  for (const key of Object.keys(after) as (keyof T)[]) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    patch[key] = after[key];
    expected[key] = saved[key] ?? (null as T[keyof T]);
  }
  return { patch, expected };
}

export function managedEventChanges(editing: ManagedEvent, draft: OrganisationEventDraft, visible: boolean | null) {
  const original = organisationEventPayload(editing.initial);
  const updated = organisationEventPayload(draft);
  const { patch, expected } = changedFields(original, updated, editing.event);
  if (patch.sponsor_logos && editing.event.sponsor_logos?.length) {
    patch.sponsor_logos = [...patch.sponsor_logos, ...editing.event.sponsor_logos.slice(1)];
  }
  const divisions = draft.divisions.flatMap<DivisionChange>(division => {
    const saved = editing.divisions.find(item => item.id === division.key);
    const start = editing.initial.divisions.find(item => item.key === division.key);
    const changes = organisationDivisionPayload(draft, division);
    if (!saved || !start) {
      if (start && !visible && JSON.stringify(organisationDivisionPayload(editing.initial, start)) === JSON.stringify(changes)) return [];
      return [{ id: division.key, new: true, patch: changes, expected: {} }];
    }
    const updatedDivision = changedFields(organisationDivisionPayload(editing.initial, start), changes, saved);
    return Object.keys(updatedDivision.patch).length ? [{ id: saved.id, ...updatedDivision }] : [];
  });
  const code = draft.accessCode.trim();
  const access = draft.requireCode !== editing.initial.requireCode || (draft.requireCode && code) ? draft.requireCode : null;
  return { patch, expected, divisions, access, code: access ? code : null, visible };
}

export function validateManagedEvent(editing: ManagedEvent, draft: OrganisationEventDraft, publishing: boolean) {
  if (!draft.title.trim()) return { step: 0, message: 'Enter an event name.' };
  const { patch, divisions, access } = managedEventChanges(editing, draft, publishing ? true : null);
  const changed = (keys: (keyof typeof patch)[]) => keys.some(key => key in patch);
  const sections = [
    publishing || changed(['slug', 'registration_opens_at', 'start_date', 'end_date', 'start_time', 'end_time', 'registration_closes_at', 'venue', 'courts_count']),
    publishing || divisions.length > 0 || access !== null || changed(['early_bird_ends_at', 'early_bird_fee', 'max_teams_capacity', 'payment_method', 'partner_requirement', 'payment_bank_name', 'payment_account_name', 'payment_account_number', 'external_payment_url']),
    publishing || changed(['custom_image_url', 'poster_image_url', 'sponsor_logos', 'prize_money_total', 'points', ...(draft.kind === 'full' ? ['organiser_email'] as const : [])]),
    changed(['organiser_email']),
  ];
  for (let step = 0; step < sections.length; step++) {
    if (!sections[step]) continue;
    const message = validateEventStep(draft, step, editing.initial.requireCode);
    if (message) return { step, message };
  }
  return null;
}

export function canPublishManagedEvent(editing: ManagedEvent) {
  const { event } = editing;
  return event.event_status !== 'cancelled' && event.sanction_status !== 'rejected'
    && event.federation_sanction_status !== 'rejected'
    && (event.sanction_status !== 'pending' || editing.canApprove);
}

export async function saveManagedOrganisationEvent(
  orgId: string, editing: ManagedEvent, draft: OrganisationEventDraft, visible: boolean | null,
): Promise<OrganisationEventSaveResult> {
  const changes = managedEventChanges(editing, draft, visible);
  const { data, error } = await supabase.rpc('update_organisation_calendar_event', {
    p_organisation: orgId, p_event_id: editing.event.id, p_changes: changes.patch, p_expected: changes.expected,
    p_divisions: changes.divisions, p_access_enabled: changes.access, p_access_code: changes.code, p_visibility: visible,
  });
  if (error?.code === 'PGRST202') throw new Error('The calendar server update is required before this version can save event changes.');
  if (error?.code === '23505') throw new Error('That event link is already in use. Choose a different link.');
  if (error?.code === '22023' || error?.code === '42501' || error?.code === '40001') throw new Error(error.message);
  if (error || !Number.isSafeInteger(data?.id)) throw new Error('The event changes couldn’t be saved. Please try again.');
  return { id: data.id, ...(typeof data.slug === 'string' ? { slug: data.slug } : {}), visible: data.visible === true, status: String(data.status ?? '') };
}
