const productionExpoProjectId = '3ed962c3-654a-4a9c-8586-3ee01cd6cb10';
const stagingSupabaseUrl = 'https://cefmzkwabdqqoagxhekc.supabase.co';
const stagingAppId = 'com.fourmpadel.app.stagingpush';
const stagingScheme = 'fourmpadel-staging-push';
const stagingSlug = '4m-padel-staging-push';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const payerEmail = /^rehearsal-([a-z0-9]+(?:-[a-z0-9]+)*)-([0-9]{4}-[0-9]{2}-[0-9]{2})-001@example\.test$/;

function validPayerEmail(email) {
  const [, run, day] = payerEmail.exec(email ?? '') ?? [];
  const parsed = new Date(day + 'T00:00:00Z');
  return Boolean(run && run.length <= 24 && Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === day);
}

function scopeFromPublicConfig({ marker, supabaseUrl, eventId, expoProjectId, authId, email, genericProjectId }) {
  if (marker !== '1' || supabaseUrl !== stagingSupabaseUrl || typeof eventId !== 'string' || !/^[1-9]\d{8,9}$/.test(eventId)) return null;
  const id = Number(eventId);
  if (id < 800_000_000 || id >= 1_100_000_000
    || !uuid.test(expoProjectId ?? '') || expoProjectId === productionExpoProjectId
    || (genericProjectId && genericProjectId !== expoProjectId)
    || !uuid.test(authId ?? '') || !validPayerEmail(email)) return null;
  return { eventId: id, expoProjectId, authId, email };
}

function stagingDevicePushBuild(env) {
  if (env.EXPO_PUBLIC_STAGING_PUSH_REHEARSAL === undefined || env.EXPO_PUBLIC_STAGING_PUSH_REHEARSAL === '0') return null;
  const scope = scopeFromPublicConfig({
    marker: env.EXPO_PUBLIC_STAGING_PUSH_REHEARSAL,
    supabaseUrl: env.EXPO_PUBLIC_SUPABASE_URL,
    eventId: env.EXPO_PUBLIC_PAID_STAGING_EVENT_ID,
    expoProjectId: env.EXPO_PUBLIC_STAGING_PUSH_EAS_PROJECT_ID,
    authId: env.EXPO_PUBLIC_STAGING_PUSH_AUTH_ID,
    email: env.EXPO_PUBLIC_STAGING_PUSH_EMAIL,
    genericProjectId: env.EXPO_PUBLIC_EAS_PROJECT_ID,
  });
  if (!scope) throw new Error('Staging push needs the exact Staging backend, a fictional payer and event, and a separate Expo project UUID.');
  const cloud = env.EAS_BUILD === 'true' || env.EAS_BUILD === '1';
  if (((cloud || env.EAS_BUILD_PROFILE) && env.EAS_BUILD_PROFILE !== 'preview')
    || ((cloud || env.EAS_BUILD_PLATFORM) && env.EAS_BUILD_PLATFORM !== 'ios')) {
    throw new Error('Use the existing internal preview profile on iOS for the Staging push rehearsal.');
  }
  return scope;
}

module.exports = { productionExpoProjectId, stagingSupabaseUrl, stagingAppId, stagingScheme, stagingSlug, scopeFromPublicConfig, stagingDevicePushBuild };
