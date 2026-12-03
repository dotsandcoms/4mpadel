import * as React from 'react';
import { openBrowserAsync } from 'expo-web-browser';
import { StyleSheet, View } from 'react-native';
import { canCheckClubLeagueFee, clubLeagueFeeLabel, formatClubLeagueFee } from '@/lib/club-league-fee';
import { useClubLeagueFee } from '@/lib/use-club-league-fee';
import { supabase } from '@/lib/supabase';
import { lightBrand as brand } from '@/theme/tokens';
import { ActionButton } from './event-ui';
import { EventText as Text } from './website-ui';

export function ClubLeagueFeeCard({ eventId, actorId, refreshKey, cancelledOnly = false }: {
  eventId: string; actorId: string; refreshKey?: number; cancelledOnly?: boolean;
}) {
  const { fee, error, busy, refresh, submit } = useClubLeagueFee(React, supabase, eventId, actorId, refreshKey);
  if (cancelledOnly ? !fee?.cancelled : !fee && !error) return null;
  return <View style={styles.box}>
    {fee && <View accessibilityLiveRegion="polite" style={styles.summary}>
      <Text style={styles.name}>{clubLeagueFeeLabel(fee)}</Text>
      {!fee.cancelled && <Text style={styles.name}>{formatClubLeagueFee(fee.amountCents)}</Text>}
    </View>}
    {(fee?.status === 'review' || fee?.refundStatus === 'needs_review') && <Text style={styles.detail}>
      Contact the organiser to check {fee.cancelled ? 'your refund' : 'your payment'}.
    </Text>}
    {error ? <>
      <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
      <ActionButton label="Reload payment" secondary onPress={refresh} />
    </> : <>
      {!cancelledOnly && fee?.canPay && !fee.cancelled && <ActionButton label={fee.status === 'due' ? 'Pay entry fee' : 'Resume checkout'}
        busy={busy === 'start'} disabled={busy === 'verify'} onPress={() => void submit('start', 'native', async url => {
          await openBrowserAsync(url, { controlsColor: brand.accent });
        })} />}
      {canCheckClubLeagueFee(fee) && <ActionButton label="Check payment" secondary busy={busy === 'verify'}
        disabled={busy === 'start'} onPress={() => void submit('verify', 'native')} />}
    </>}
  </View>;
}

const styles = StyleSheet.create({
  box: { gap: 10, borderRadius: 10, borderColor: brand.edge, borderWidth: 1, padding: 12 },
  summary: { gap: 8, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  name: { color: brand.premium, fontWeight: '700', fontSize: 14 },
  detail: { color: brand.muted, fontSize: 13 },
  error: { color: brand.danger, fontSize: 13 },
});
