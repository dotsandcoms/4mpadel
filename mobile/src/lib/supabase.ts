import { createClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import './polyfill-webcrypto';
import { isPaidStagingCheckoutBinding } from './paid-staging-checkout-config';
import { protectDataApi } from './protected-data-api';
import { installedStagingDevicePushScope, stagingDevicePushBuild } from './staging-device-push-scope';

/**
 * Supabase client for the native app.
 *
 * This points at the SAME project as the website, so accounts, RLS policies
 * and player records carry over untouched — someone who registered on
 * 4mpadel.com signs in here with the same credentials.
 *
 * Three differences from the web client in src/supabaseClient.js, all of them
 * deliberate:
 *
 *   1. storage      — SecureStore (iOS Keychain / Android Keystore), never
 *                     AsyncStorage. Refresh tokens are bearer credentials and
 *                     belong in hardware-backed storage.
 *   2. flowType     — PKCE. A mobile app cannot hold an OAuth client secret,
 *                     so the implicit flow is not an option.
 *   3. detectSessionInUrl — false. There is no URL bar in a native app, and
 *                     leaving this true is the single most common cause of
 *                     broken OAuth in Expo apps ported from web.
 *
 * The publishable key below is public by design and WILL be extracted from the
 * app binary. That is expected and safe: every actual security guarantee is
 * enforced server-side by RLS. Never put the service-role key in this app.
 */

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const supabaseKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
const paidStagingEventId = process.env.EXPO_PUBLIC_PAID_STAGING_EVENT_ID;
if (stagingDevicePushBuild && !installedStagingDevicePushScope()) {
  throw new Error('Staging push needs a valid isolated iPhone build before opening a backend connection.');
}
if (paidStagingEventId && !isPaidStagingCheckoutBinding(supabaseUrl, paidStagingEventId)) {
  throw new Error('Paid checkout rehearsal requires the exact 4M Staging URL and a fictional tournament ID.');
}

if (!supabaseUrl || !supabaseKey) {
  console.error(
    '[Supabase] Missing EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY. ' +
      'Copy .env.example to .env and restart the dev server.'
  );
}

/**
 * SecureStore rejects some key characters. Large values can fail on the
 * underlying OS; let errors surface rather than silently losing a session.
 */
const SecureStorageAdapter = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
};

export const supabase = protectDataApi(createClient(supabaseUrl, supabaseKey, {
  auth: {
    // SecureStore is unavailable on the web target; fall back to the default.
    storage: Platform.OS === 'web' ? undefined : SecureStorageAdapter,
    flowType: 'pkce',
    // Native refresh is managed by app visibility at the root layout.
    autoRefreshToken: Platform.OS === 'web',
    persistSession: true,
    detectSessionInUrl: false,
  },
}), { enabled: false });

export const isSupabaseConfigured = () => Boolean(supabaseUrl && supabaseKey);
