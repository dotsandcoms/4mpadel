export type StagingDevicePushScope = { eventId: number; expoProjectId: string; authId: string; email: string };
export const stagingSupabaseUrl: string;
export const stagingAppId: string;
export const stagingScheme: string;
export const stagingSlug: string;
export function scopeFromPublicConfig(input: {
  marker?: string; supabaseUrl?: string; eventId?: string; expoProjectId?: string;
  authId?: string; email?: string; genericProjectId?: string;
}): StagingDevicePushScope | null;
