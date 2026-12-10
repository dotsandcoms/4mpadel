import type { SupabaseClient } from '@supabase/supabase-js';

export type FederationBranding = {
  name: string;
  shortName: string;
  slug: string;
  logoUrl: string;
};

type EventFederationFields = {
  federation_id?: string | null;
  federation_sanction_status?: string | null;
  is_weekly?: boolean | null;
  sapa_status?: string | null;
};

const sapaTiers = new Set(['bronze', 'silver', 'gold', 's gold', 'super gold', 'major']);

export async function fetchPublishedFederationBranding(client: SupabaseClient, federationId?: string | null): Promise<FederationBranding | null> {
  const query = client.from('federations')
    .select('name, short_name, slug, logo_url')
    .eq('status', 'published');
  const { data, error } = await (federationId ? query.eq('id', federationId) : query.eq('slug', 'sapa')).maybeSingle();
  if (error || !data) return null;
  const logoUrl = data.logo_url?.trim();
  if (!logoUrl) return null;
  return { name: data.name, shortName: data.short_name || data.name, slug: data.slug, logoUrl };
}

export async function fetchEventFederationBranding(client: SupabaseClient, event: EventFederationFields) {
  const sanctionStatus = event.federation_sanction_status;
  if (event.is_weekly || sanctionStatus === 'pending' || sanctionStatus === 'rejected') return null;
  if (!event.federation_id && !sapaTiers.has(event.sapa_status?.trim().toLowerCase() || '')) return null;
  return fetchPublishedFederationBranding(client, event.federation_id);
}
