import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { HomeAction } from '@/components/home-action';
import { LicenseSummary } from '@/components/license-summary';
import { fetchLicenses, type LicenseBundle } from '@/lib/licenses';
import { supabase } from '@/lib/supabase';
import { lightBrand as b, loadingBlue } from '@/theme/tokens';

type LicenceState =
  | { status: 'loading' | 'signed-out' | 'error' }
  | { status: 'ready'; bundle: LicenseBundle };

export function CurrentSapaLicence({ logoUrl }: { logoUrl: string | null }) {
  const router = useRouter();
  const [state, setState] = useState<LicenceState>({ status: 'loading' });
  const [retry, setRetry] = useState(0);

  useFocusEffect(useCallback(() => {
    let active = true;
    let owner: string | null | undefined;
    let request = 0;
    setState({ status: 'loading' });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      const userId = session?.user.id ?? null;
      if (!active || userId === owner) return;
      owner = userId;
      const version = ++request;
      if (!userId) {
        setState({ status: 'signed-out' });
        return;
      }

      setState({ status: 'loading' });
      // Start the authenticated RPC after the auth callback returns.
      void Promise.resolve().then(async () => {
        if (!active || version !== request) return;
        try {
          const bundle = await fetchLicenses();
          if (active && version === request) setState(bundle ? { status: 'ready', bundle } : { status: 'error' });
        } catch {
          if (active && version === request) setState({ status: 'error' });
        }
      });
    });

    return () => { active = false; subscription.unsubscribe(); };
  }, [retry]));

  if (state.status === 'ready') return <LicenseSummary key={state.bundle.player_id} bundle={state.bundle} logoUrl={logoUrl} />;
  if (state.status === 'loading') return <ActivityIndicator accessibilityLabel="Loading your SAPA licence" color={loadingBlue} style={styles.loading} />;

  const signedOut = state.status === 'signed-out';
  return <View style={styles.notice}>
    <Text style={styles.message}>{signedOut ? 'Sign in to view your SAPA licence.' : 'Your SAPA licence could not load.'}</Text>
    <HomeAction label={signedOut ? 'Sign in' : 'Try again'} onPress={() => {
      if (signedOut) router.push('/(auth)/sign-in');
      else setRetry(value => value + 1);
    }} />
  </View>;
}

const styles = StyleSheet.create({
  loading: { minHeight: 56 },
  notice: { alignItems: 'flex-start', gap: 6, backgroundColor: b.elevated, borderRadius: 14, padding: 14 },
  message: { color: b.muted, fontSize: 14, lineHeight: 20 },
});
