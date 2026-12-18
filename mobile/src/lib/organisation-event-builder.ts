import { publicPhoto, publicUrl } from './clubs';
import { supabase } from './supabase';

export type EventKind = 'full' | 'quick';
export const quickEventSteps = ['Event details', 'Event setup', 'Media & prizes', 'Additional info', 'Review & create'];
export const quickFormats = ['TBC', 'Americano', 'Mexicano', 'King of the Court', 'Knockout', 'Round Robin', 'Free Play'];
export const quickCourtTypes = ['Indoor', 'Outdoor', 'Mixed', 'Panoramic'];
export const quickEntryOptions = [
  { id: 'Required', name: 'Partner' }, { id: 'Not required', name: 'Solo' }, { id: 'Optional', name: 'Either' },
];
export const quickPaymentMethods = [
  { id: 'platform', name: '4M Event Manager' }, { id: 'eft', name: 'EFT' },
  { id: 'external', name: 'External link' }, { id: 'free', name: 'Free entry' },
];
export const sapaEventTiers = ['None', 'Bronze', 'Silver', 'Gold', 'Super Gold', 'Major'];
export const eventSeriesTags = ['None', 'Broll', 'SAPA', 'Club', 'Social', 'Internal', '360 Padel', 'SA Grand'];
export const sapaWinnerPoints: Record<string, string> = { None: '', Bronze: '300', Silver: '500', Gold: '1000', 'Super Gold': '1500', Major: '2600' };
export const fullFormats = ['TBC', 'Knockout', 'Groups', 'Groups + Knockout', 'Round Robin', 'Americano', 'Mexicano'];
export const paymentMethods = [
  { id: 'platform', name: 'Collect through 4M Event Manager' }, { id: 'eft', name: 'EFT / direct bank deposit' },
  { id: 'external', name: 'External payment link' }, { id: 'free', name: 'No entry-fee payment required' },
];
export type EventDivisionDraft = {
  key: string; name: string; format: string; gender: string; age: string; scoring: string; limit: string; fee: string; license: boolean;
  closeDate: string; closeTime: string; level: string; details: string;
};
export type OrganisationEventDraft = {
  kind: EventKind; title: string; slug: string; start: string; end: string; startTime: string; endTime: string;
  openDate: string; openTime: string; closeDate: string; closeTime: string; venue: string; clubId: string | null; city: string; address: string; courts: string;
  tier: string; seriesTag: string; badge: string; points: string;
  capacity: string; courtType: string; partner: string; payment: string; externalUrl: string;
  allowLatePayment: boolean; allowTemporaryLicense: boolean; defaultLicense: boolean; backDraw: string;
  earlyBirdDate: string; earlyBirdTime: string; earlyBirdFee: string;
  bank: string; accountName: string; accountNumber: string; branch: string; reference: string;
  accessCode: string; requireCode: boolean; poster: string; eventPoster: string; sponsor: string; prize: string;
  description: string; rules: string; contactPerson: string; contactPhone: string; contactEmail: string; federation: string; divisions: EventDivisionDraft[];
};

export function newDivision(key: string, kind: EventKind): EventDivisionDraft {
  return { key, name: kind === 'quick' ? 'Open' : '', format: kind === 'quick' ? 'TBC' : 'Knockout',
    gender: kind === 'quick' ? 'Mixed' : '', age: '', scoring: 'golden', limit: '', fee: '', license: false,
    closeDate: '', closeTime: '', level: '', details: '' };
}

export function newOrganisationEvent(kind: EventKind, contact?: { contact_email: string | null; contact_phone: string | null }): OrganisationEventDraft {
  const quick = kind === 'quick';
  return {
    kind, title: '', slug: '', start: '', end: '', startTime: quick ? '' : '17:00', endTime: quick ? '' : '22:00',
    openDate: '', openTime: '09:00', closeDate: '', closeTime: '17:00',
    venue: '', clubId: null, city: '', address: '', courts: quick ? '1' : '', capacity: quick ? '8' : '', courtType: quick ? 'Indoor' : 'Outdoor', partner: 'Required',
    tier: 'None', seriesTag: quick ? 'Social' : 'None', badge: '', points: '',
    payment: 'platform', allowLatePayment: true, allowTemporaryLicense: !quick, defaultLicense: false,
    backDraw: 'Plate Included', earlyBirdDate: '', earlyBirdTime: '17:00', earlyBirdFee: '', externalUrl: '', bank: '', accountName: '', accountNumber: '', branch: '', reference: '',
    accessCode: '', requireCode: false, poster: '', eventPoster: '', sponsor: '', prize: '', description: '', rules: '',
    contactPerson: '', contactPhone: contact?.contact_phone ?? '', contactEmail: contact?.contact_email ?? '',
    federation: '', divisions: [newDivision('first', kind)],
  };
}

function isCalendarDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function defaultRegistrationOpen(start: string) {
  if (!isCalendarDay(start)) return '';
  const [year, month, day] = start.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month - 1, 0));
  lastDay.setUTCDate(Math.min(day, lastDay.getUTCDate()));
  return lastDay.toISOString().slice(0, 10);
}

export function titleEventSlug(title: string, kind: EventKind, start = '') {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) return '';
  if (kind === 'quick' && start) return slug + '-' + start;
  return /^\d+$/.test(slug) ? 'event-' + slug : slug;
}

function localDateTime(date: string, time: string) {
  if (!date || !time) return null;
  const value = new Date(date + 'T' + time + ':00+02:00');
  return Number.isNaN(value.getTime()) ? null : value.toISOString();
}

export function eventDateLabel(date: string) {
  return isCalendarDay(date) ? new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'Africa/Johannesburg' }).format(new Date(date + 'T12:00:00+02:00')) : '';
}

function nonNegativeMoney(value: string) {
  return /^\d{1,8}(?:\.\d{1,2})?$/.test(value);
}

function positiveWhole(value: string) {
  return /^\d{1,5}$/.test(value) && Number(value) > 0;
}

export function validateEventStep(event: OrganisationEventDraft, step: number, alreadyProtected = false): string | null {
  const quick = event.kind === 'quick';
  if (step === 0) {
    if (!event.title.trim() || !event.venue.trim()) return 'Enter an event name and venue.';
    if (!isCalendarDay(event.start)) return 'Choose a valid start date.';
    if (event.end && !isCalendarDay(event.end)) return 'Choose a valid end date.';
    if (![event.startTime, event.endTime, event.closeTime].every(value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value))) {
      return 'Choose the start, end and registration closing times.';
    }
    if (event.end && event.end < event.start) return 'Choose an end date on or after the start date.';
    if ((!event.end || event.end === event.start) && event.startTime >= event.endTime) return 'Choose an end time after the start time.';
    if (!isCalendarDay(event.closeDate) || event.closeDate + event.closeTime > event.start + event.startTime) return 'Choose a registration deadline on or before the event starts.';
    if (event.slug.trim() && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(event.slug.trim())) return 'Use lowercase letters, numbers and hyphens for the event link.';
    if (!quick && event.openDate && (!isCalendarDay(event.openDate) || !localDateTime(event.openDate, event.openTime)
      || event.openDate + event.openTime >= event.closeDate + event.closeTime)) return 'Registration must open before it closes.';
    if (event.courts && !positiveWhole(event.courts)) return 'Enter the number of courts as a whole number.';
  }
  if (step === 1) {
    if (quick && !positiveWhole(event.capacity)) return 'Enter a valid maximum number of players.';
    if (!quick && event.capacity && !positiveWhole(event.capacity)) return 'Enter a valid maximum number of teams.';
    if (!quick && (event.earlyBirdDate || event.earlyBirdFee) && (!isCalendarDay(event.earlyBirdDate)
      || !localDateTime(event.earlyBirdDate, event.earlyBirdTime) || !nonNegativeMoney(event.earlyBirdFee)
      || event.earlyBirdDate + event.earlyBirdTime > event.closeDate + event.closeTime)) return 'Check the early-bird price and deadline.';
    if (event.divisions.some(division => !division.name.trim())) return 'Give every division a name.';
    const names = event.divisions.map(division => division.name.trim().toLowerCase());
    if (new Set(names).size !== names.length) return 'Use a different name for each division.';
    if (event.divisions.some(division => division.limit && !positiveWhole(division.limit))) return 'Enter division limits as whole numbers.';
    if (event.payment !== 'free' && event.divisions.some(division => !nonNegativeMoney(division.fee))) {
      return quick ? 'Enter the price per player in rand.' : 'Enter an entry fee in rand for each division.';
    }
    if (!quick && event.divisions.some(division => division.closeDate && (!isCalendarDay(division.closeDate)
      || !localDateTime(division.closeDate, division.closeTime) || division.closeDate + division.closeTime > event.closeDate + event.closeTime))) {
      return 'Set each division’s closing time on or before the event’s registration deadline.';
    }
    if (event.payment === 'external' && !publicUrl(event.externalUrl.trim())) return 'Enter the complete payment website address.';
    if (event.payment === 'eft' && (!event.bank.trim() || !event.accountNumber.trim() || (!quick && !event.accountName.trim()))) {
      return quick ? 'Enter the bank name and account number.' : 'Enter the bank name, account name and account number.';
    }
    const accessCode = event.accessCode.trim();
    if (event.requireCode && (!alreadyProtected || accessCode) && quick && (Array.from(accessCode).length < 6 || Array.from(accessCode).length > 64)) return 'Use an access code of 6–64 characters.';
    if (event.requireCode && (!alreadyProtected || accessCode) && !quick && !/^[A-Za-z\d-]{4,32}$/.test(accessCode)) return 'Use 4 to 32 letters, numbers or hyphens for the access code.';
  }
  if (step === 2) {
    if (event.poster && !publicPhoto(event.poster.trim())) return 'Enter a complete link to the event poster.';
    if (event.eventPoster && !publicPhoto(event.eventPoster.trim())) return 'Choose a valid event poster.';
    if (event.sponsor && !publicPhoto(event.sponsor.trim())) return 'Enter a complete link to the sponsor logo.';
    if (event.points && !/^\d{1,7}$/.test(event.points)) return 'Enter winner points as a whole number.';
    if (event.prize && !nonNegativeMoney(event.prize)) return 'Enter the prize amount in rand.';
  }
  if (step === (quick ? 3 : 2) && event.contactEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(event.contactEmail.trim())) {
    return 'Enter a valid contact email address.';
  }
  return null;
}

export function organisationEventPayload(event: OrganisationEventDraft) {
  const quick = event.kind === 'quick';
  const first = event.divisions[0];
  const fee = event.payment === 'free' ? 0 : Number(first.fee);
  const end = event.end || event.start;
  return {
    event_name: event.title.trim(), slug: event.slug.trim() || null, start_date: event.start, end_date: end,
    event_dates: end === event.start ? eventDateLabel(event.start) : [eventDateLabel(event.start), eventDateLabel(end)].join(' – '),
    start_time: event.startTime, end_time: event.endTime,
    registration_opens_at: quick ? null : localDateTime(event.openDate || defaultRegistrationOpen(event.start), event.openTime),
    registration_closes_at: localDateTime(event.closeDate, event.closeTime),
    allow_payments_after_close: event.allowLatePayment, allow_temporary_license: event.allowTemporaryLicense,
    license_required_default: event.defaultLicense, back_draw_options: quick ? null : event.backDraw || null,
    early_bird_ends_at: quick ? null : localDateTime(event.earlyBirdDate, event.earlyBirdTime),
    early_bird_fee: !quick && event.earlyBirdFee ? Number(event.earlyBirdFee) : null,
    venue: event.venue.trim(), club_id: event.clubId, city: event.city.trim() || null, address: event.address.trim() || null,
    indoor_outdoor: event.courtType || null,
    courts_count: event.courts ? Number(event.courts) : null, max_players: quick ? Number(event.capacity) : null, max_teams_capacity: event.capacity ? Number(event.capacity) : null,
    payment_method: event.payment, entry_fee: fee, partner_requirement: event.partner,
    sapa_status: quick ? 'None' : event.tier, tournament_tag: quick ? 'Social' : event.seriesTag,
    organiser_badge_text: quick ? null : event.badge.trim() || null, points: !quick && event.points ? Number(event.points) : null,
    default_match_format: first.format, custom_image_url: event.poster.trim() || null,
    poster_image_url: quick ? null : event.eventPoster.trim() || null,
    sponsor_logos: event.sponsor.trim() ? [event.sponsor.trim()] : [],
    prize_money_total: event.prize ? Number(event.prize) : null, description: event.description.trim() || null,
    contact_details: event.contactPerson.trim() || null,
    organiser_phone: event.contactPhone.trim() || null,
    organiser_email: event.contactEmail.trim() || null,
    rules_regs: event.rules.trim() || null, is_quick_event: quick,
    federation_id: quick ? null : event.federation || null,
    scoring_point: first.scoring,
    external_payment_url: event.payment === 'external' ? event.externalUrl.trim() : null,
    payment_bank_name: event.payment === 'eft' ? event.bank.trim() : null,
    payment_account_name: event.payment === 'eft' ? event.accountName.trim() || null : null,
    payment_account_number: event.payment === 'eft' ? event.accountNumber.trim() : null,
    payment_branch_code: event.payment === 'eft' ? event.branch.trim() || null : null,
    payment_reference_note: event.payment === 'eft' ? event.reference.trim() || null : null,
  };
}

export function organisationDivisionPayload(event: OrganisationEventDraft, division: EventDivisionDraft) {
  return {
    name: division.name.trim(), format: division.format, gender: division.gender || null,
    age_category: division.age || null, scoring_point: division.scoring,
    entry_limit: event.kind === 'quick' ? Number(event.capacity) : division.limit ? Number(division.limit) : null,
    entry_fee: event.payment === 'free' ? 0 : Number(division.fee),
    license_required: division.license,
    entries_close_at: event.kind === 'quick' ? null : localDateTime(division.closeDate, division.closeTime),
    suggested_level: division.level.trim() || null, details: division.details.trim() || null,
  };
}

export type OrganisationEventSaveResult = { id: number; slug?: string; visible: boolean; status: string };

export async function createOrganisationEvent(orgId: string, requestId: string, event: OrganisationEventDraft, publish = true) {
  const { data, error } = await supabase.rpc('create_organisation_calendar_event', {
    p_organisation: orgId,
    p_request: requestId,
    p_event: { ...organisationEventPayload(event), is_visible: publish },
    p_divisions: event.divisions.map(division => organisationDivisionPayload(event, division)),
    p_access_code: event.requireCode ? event.accessCode.trim() : null,
  });
  if (error?.code === 'PGRST202') throw new Error('The calendar server update is required before this version can create events.');
  if (error?.code === '42501') throw new Error('You no longer have permission to create events for this organisation.');
  if (error?.code === '23505') throw new Error('That event link is already in use. Choose a different link.');
  if (error?.code === '22023') throw new Error(error.message);
  if (error || !Number.isSafeInteger(data?.id)) throw new Error('The event couldn’t be saved. Try again to check or finish the same request.');
  return { id: data.id as number, ...(typeof data.slug === 'string' ? { slug: data.slug } : {}), visible: data.visible === true, status: String(data.status ?? '') };
}
