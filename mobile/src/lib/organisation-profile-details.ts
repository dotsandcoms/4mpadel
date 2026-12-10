import { publicPhoto, publicUrl } from './clubs';

export const organisationSocials = [
  { key: 'instagram', label: 'Instagram', icon: 'logo-instagram' },
  { key: 'facebook', label: 'Facebook', icon: 'logo-facebook' },
  { key: 'tiktok', label: 'TikTok', icon: 'logo-tiktok' },
  { key: 'youtube', label: 'YouTube', icon: 'logo-youtube' },
] as const;

export type OrganisationSocialKey = (typeof organisationSocials)[number]['key'];
export type OrganisationSponsor = Record<string, unknown> & { name?: string; logo_url?: string | null };

export const organisationDetailFields = 'website_url,contact_email,contact_phone,whatsapp_number,socials,sponsors';
export type OrganisationDetailRow = {
  website_url: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  whatsapp_number: string | null;
  socials: unknown;
  sponsors: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function organisationSocialValues(value: unknown) {
  return isRecord(value) ? value : {};
}

export function organisationSponsorValues(value: unknown): OrganisationSponsor[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map(item => ({
    ...item,
    name: typeof item.name === 'string' ? item.name : undefined,
    logo_url: typeof item.logo_url === 'string' ? item.logo_url : undefined,
  }));
}

export function organisationProfileDetails(row: OrganisationDetailRow) {
  const email = row.contact_email?.trim();
  const phone = row.contact_phone?.trim();
  const phoneNumber = phone?.replace(/[().\s-]/g, '');
  const whatsapp = row.whatsapp_number?.replace(/[+().\s-]/g, '').replace(/^00/, '').replace(/^0(?=\d{9}$)/, '27');
  const website = publicUrl(row.website_url);
  const socials = organisationSocialValues(row.socials);
  return {
    contact: [
      email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? { label: 'Email', detail: email, url: 'mailto:' + encodeURIComponent(email).replace('%40', '@'), icon: 'mail-outline' as const } : null,
      phone && phoneNumber && /^\+?\d{7,15}$/.test(phoneNumber) ? { label: 'Phone', detail: phone, url: 'tel:' + phoneNumber, icon: 'call-outline' as const } : null,
      whatsapp && /^\d{7,15}$/.test(whatsapp) ? { label: 'WhatsApp', detail: row.whatsapp_number, url: 'https://wa.me/' + whatsapp, icon: 'logo-whatsapp' as const } : null,
      website ? { label: 'Website', detail: null, url: website, icon: 'globe-outline' as const } : null,
    ].filter(item => item !== null),
    socialLinks: organisationSocials.flatMap(platform => {
      const url = publicUrl(socials[platform.key]);
      return url ? [{ ...platform, url }] : [];
    }),
    sponsors: organisationSponsorValues(row.sponsors).flatMap(item => {
      const logo = publicPhoto(item.logo_url);
      return logo ? [{ logo, name: item.name?.trim() || '' }] : [];
    }),
  };
}
