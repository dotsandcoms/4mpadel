import { publicPhoto, publicUrl } from './clubs';
import { plainText } from './event-rules';
import {
  organisationDetailFields, organisationSocials, organisationSocialValues, organisationSponsorValues,
  type OrganisationDetailRow, type OrganisationSponsor,
} from './organisation-profile-details';
import { supabase } from './supabase';

const eventFields = 'id,event_name,start_date,end_date,venue,is_visible,is_manual,is_quick_event,sanction_status,event_status,registration_access';
const pastEventFields = `${eventFields},poster_image_url,custom_image_url,image_url` as const;
const orgFields = `id,slug,name,about,org_type,coverage,status,logo_url,cover_image_url,${organisationDetailFields}` as const;
type OrgRow = OrganisationDetailRow & {
  id: string; slug: string; name: string; about: string | null; org_type: string | null;
  coverage: string | null; status: string; logo_url: string | null; cover_image_url: string | null;
};

export type OrganisationWorkspace = OrgRow & { role: string; canEdit: boolean; canCreate: boolean };
const organisationTextFields = ['name', 'about', 'website_url', 'contact_email', 'contact_phone', 'whatsapp_number', 'logo_url', 'cover_image_url'] as const;
export type OrganisationTextField = (typeof organisationTextFields)[number];
export type OrganisationInfo = Pick<OrgRow, OrganisationTextField> & {
  socials: Record<string, unknown>;
  sponsors: OrganisationSponsor[];
};
export type OrganisationEvent = {
  id: number; event_name: string; start_date: string | null; end_date: string | null; venue: string | null;
  is_visible: boolean | null; is_manual: boolean | null; is_quick_event: boolean | null; sanction_status: string | null;
  event_status: string | null; registration_access: string | null; posterUrl?: string | null;
};
export type OrganisationAlbum = { id: string; title: string; cover: string | null };

export async function fetchMyOrganisations(email: string, signal: AbortSignal): Promise<OrganisationWorkspace[]> {
  const address = email.trim().toLowerCase();
  if (!address) return [];
  const { data: memberships, error: accessError } = await supabase.from('organisation_members')
    .select('organisation_id,user_email,role').ilike('user_email', address).abortSignal(signal);
  if (accessError) throw accessError;
  const roles = new Map<string, string>();
  for (const member of memberships ?? []) {
    if (member.user_email?.trim().toLowerCase() !== address || !member.role) continue;
    const existing = roles.get(member.organisation_id);
    if (existing !== 'owner' && (existing !== 'admin' || member.role === 'owner')) {
      roles.set(member.organisation_id, member.role);
    }
  }
  if (!roles.size) return [];
  const { data, error } = await supabase.from('organisations').select(orgFields)
    .in('id', [...roles.keys()]).order('name').abortSignal(signal);
  if (error) throw error;
  return ((data ?? []) as OrgRow[]).flatMap(org => {
    const role = roles.get(org.id);
    if (!role) return [];
    const canEdit = role === 'owner' || role === 'admin';
    return [{ ...org, role, canEdit, canCreate: canEdit && org.status === 'approved' }];
  });
}

export const organisationPageSize = 24;

export async function fetchOrganisationWorkspaceContent(id: string, limit: number, signal: AbortSignal) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const eventQuery = <Fields extends string>(fields: Fields) => supabase.from('calendar').select(fields).eq('organisation_id', id);
  const [upcoming, past, albums] = await Promise.all([
    eventQuery(eventFields).or('end_date.gte.' + today + ',and(end_date.is.null,start_date.gte.' + today + '),and(start_date.is.null,end_date.is.null)')
      .order('start_date', { ascending: true, nullsFirst: false }).order('id').limit(limit + 1).abortSignal(signal),
    eventQuery(pastEventFields).or('end_date.lt.' + today + ',and(end_date.is.null,start_date.lt.' + today + ')')
      .order('start_date', { ascending: false, nullsFirst: false }).order('id').limit(limit + 1).abortSignal(signal),
    supabase.from('albums').select('id,title,cover_image_url').eq('organisation_id', id)
      .eq('is_active', true).is('parent_album_id', null).order('album_date', { ascending: false, nullsFirst: false })
      .order('id').limit(limit + 1).abortSignal(signal),
  ]);
  return {
    upcoming: (upcoming.data ?? []).slice(0, limit) as OrganisationEvent[],
    past: (past.data ?? []).slice(0, limit).map(event => ({
      ...event,
      posterUrl: publicPhoto(event.poster_image_url) || publicPhoto(event.custom_image_url) || publicPhoto(event.image_url),
    })) as OrganisationEvent[],
    albums: (albums.data ?? []).slice(0, limit)
      .map(row => ({ id: String(row.id), title: row.title || 'Album', cover: publicPhoto(row.cover_image_url) })),
    moreUpcoming: (upcoming.data?.length ?? 0) > limit,
    morePast: (past.data?.length ?? 0) > limit,
    moreAlbums: (albums.data?.length ?? 0) > limit,
    upcomingFailed: !!upcoming.error,
    pastFailed: !!past.error,
    albumsFailed: !!albums.error,
  };
}

export function organisationInfo(org: OrganisationWorkspace): OrganisationInfo {
  return {
    name: org.name, about: plainText(org.about), website_url: publicUrl(org.website_url),
    contact_email: org.contact_email, contact_phone: org.contact_phone, whatsapp_number: org.whatsapp_number,
    socials: organisationSocialValues(org.socials), sponsors: organisationSponsorValues(org.sponsors),
    logo_url: publicPhoto(org.logo_url), cover_image_url: publicPhoto(org.cover_image_url),
  };
}

export async function saveOrganisationInfo(org: OrganisationWorkspace, info: OrganisationInfo) {
  const previous = organisationInfo(org);
  const patch: Partial<OrganisationInfo> = {};
  for (const key of organisationTextFields) {
    const value = info[key]?.trim() || '';
    if (value !== (previous[key] ?? '')) {
      if (key === 'website_url' && value && !publicUrl(value)) throw new Error('Use a complete website link.');
      if (key === 'whatsapp_number' && value && !/^\+?\d{7,15}$/.test(value.replace(/[().\s-]/g, ''))) {
        throw new Error('Enter a valid WhatsApp number.');
      }
      if ((key === 'logo_url' || key === 'cover_image_url') && value && !publicPhoto(value)) {
        throw new Error('Choose the image again and try saving.');
      }
      if (key === 'name') patch.name = value;
      else patch[key] = value || null;
    }
  }
  const socials = { ...previous.socials };
  for (const { key, label } of organisationSocials) {
    if (info.socials[key] === previous.socials[key]) continue;
    const input = typeof info.socials[key] === 'string' ? info.socials[key].trim() : '';
    const url = input ? publicUrl(input) : null;
    if (input && !url) throw new Error('Enter a complete ' + label + ' link.');
    if (url) socials[key] = url;
    else delete socials[key];
    patch.socials = socials;
  }
  if (JSON.stringify(info.sponsors) !== JSON.stringify(previous.sponsors)) patch.sponsors = info.sponsors;
  if (Object.keys(patch).length === 0) return org;
  const { data, error } = await supabase.from('organisations').update(patch).eq('id', org.id).select(orgFields).maybeSingle();
  if (error || !data) throw new Error('Organisation changes couldn’t be saved. Check your access and try again.');
  return { ...org, ...(data as OrgRow) };
}

export { eventPublicationLabel as organisationEventState } from './event-publication';
