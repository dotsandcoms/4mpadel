import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';

import { pinLiveScore, supportsScorePinning, unpinLiveScore, usePinnedScore, type LiveScorePresentation } from '@/lib/pro-live-score-pin';
import { lightBrand as brand } from '@/theme/tokens';

export function ProLiveScoreButton({ id, live, presentation }: {
  id: number;
  live: boolean;
  presentation?: LiveScorePresentation;
}) {
  const active = usePinnedScore(id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!supportsScorePinning || (!live && !active)) return null;
  const pinLabel = Platform.OS === 'ios' ? 'Pin to Lock Screen' : 'Pin live score';
  const label = active ? 'Unpin live score' : pinLabel;

  const toggle = async () => {
    setBusy(true);
    setError('');
    try { await (active ? unpinLiveScore(id) : pinLiveScore(id, presentation)); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Could not change this live score.'); }
    finally { setBusy(false); }
  };

  return <View style={{ gap: 6 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy} onPress={() => void toggle()}
      style={{ alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: 14, borderRadius: 22, backgroundColor: brand.glass,
        flexDirection: 'row', alignItems: 'center', gap: 8, opacity: busy ? 0.6 : 1 }}>
      <Ionicons name={active ? 'pin' : 'pin-outline'} size={17} color={brand.accent} accessible={false} />
      <Text style={{ color: brand.accent, fontWeight: '700' }}>{busy ? 'Updating…' : label}</Text>
    </Pressable>
    {!!error && <Text accessibilityRole="alert" style={{ color: brand.danger, fontSize: 13 }}>{error}</Text>}
  </View>;
}
