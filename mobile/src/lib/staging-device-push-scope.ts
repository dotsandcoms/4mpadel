import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import {
  scopeFromPublicConfig, stagingAppId, stagingScheme, stagingSlug, stagingSupabaseUrl, type StagingDevicePushScope,
} from '../../staging-device-push-config.cjs';

export type { StagingDevicePushScope };
export const stagingDevicePushBuild = process.env.EXPO_PUBLIC_STAGING_PUSH_REHEARSAL === '1'
  || Boolean(Constants.expoConfig?.extra?.stagingDevicePush);

export function installedStagingDevicePushScope(): StagingDevicePushScope | null {
  const scope = scopeFromPublicConfig({
    marker: process.env.EXPO_PUBLIC_STAGING_PUSH_REHEARSAL,
    supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL,
    eventId: process.env.EXPO_PUBLIC_PAID_STAGING_EVENT_ID,
    expoProjectId: process.env.EXPO_PUBLIC_STAGING_PUSH_EAS_PROJECT_ID,
    authId: process.env.EXPO_PUBLIC_STAGING_PUSH_AUTH_ID,
    email: process.env.EXPO_PUBLIC_STAGING_PUSH_EMAIL,
    genericProjectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID,
  });
  const manifest = Constants.expoConfig;
  const embedded = manifest?.extra?.stagingDevicePush;
  if (!scope || Platform.OS !== 'ios' || Application.applicationId !== stagingAppId
    || manifest?.slug !== stagingSlug || manifest.scheme !== stagingScheme
    || manifest.extra?.eas?.projectId !== scope.expoProjectId
    || (Constants.easConfig?.projectId && Constants.easConfig.projectId !== scope.expoProjectId)
    || embedded?.eventId !== scope.eventId || embedded?.expoProjectId !== scope.expoProjectId
    || embedded?.authId !== scope.authId || embedded?.email !== scope.email) return null;
  return scope;
}

export function exactStagingPushUser(scope: StagingDevicePushScope, user: { id: string; email?: string } | null | undefined) {
  return user?.id === scope.authId && user.email === scope.email;
}

export function exactStagingPushClaims(scope: StagingDevicePushScope, value: unknown) {
  if (!value || typeof value !== 'object') return false;
  const claims = value as Record<string, unknown>;
  const audience = claims.aud;
  return claims.iss === stagingSupabaseUrl + '/auth/v1'
    && (audience === 'authenticated' || (Array.isArray(audience) && audience.length === 1 && audience[0] === 'authenticated'))
    && claims.role === 'authenticated' && claims.sub === scope.authId && claims.email === scope.email;
}

export function stagingDevicePushPath(scope: StagingDevicePushScope, value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  return Object.keys(data).length === 2 && Object.hasOwn(data, 'type') && Object.hasOwn(data, 'eventId')
    && data.type === 'staging_device_push' && data.eventId === scope.eventId
    ? '/events/' + scope.eventId : null;
}
