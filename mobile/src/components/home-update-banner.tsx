import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from 'expo-router';
import * as Updates from 'expo-updates';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, FadeOutUp, ReduceMotion } from 'react-native-reanimated';
import { lightBrand as brand, motion } from '@/theme/tokens';

const checkInterval = 15 * 60 * 1000;
const enter = FadeInDown.duration(motion.duration.base).reduceMotion(ReduceMotion.System);
const exit = FadeOutUp.duration(motion.duration.fast).reduceMotion(ReduceMotion.System);

export function HomeUpdateBanner({ visible, top }: { visible: boolean; top: number }) {
  const updates = Updates.useUpdates();
  const focused = useIsFocused();
  const lastCheck = useRef<number | null>(null);
  const checking = useRef(false);
  const restartInProgress = useRef(false);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [dismissedId, setDismissedId] = useState<string>();
  const [restartErrorId, setRestartErrorId] = useState<string>();
  const pendingId = updates.isUpdatePending ? updates.downloadedUpdate?.updateId : undefined;
  const canCheck = Updates.isEnabled && !__DEV__ && !updates.isStartupProcedureRunning && !updates.isUpdatePending;

  useEffect(() => {
    if (!Updates.isEnabled) return;
    const subscription = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!canCheck || !focused || !foreground || checking.current) return;
    const now = Date.now();
    if (lastCheck.current !== null && now - lastCheck.current < checkInterval) return;
    lastCheck.current = now;
    checking.current = true;
    const check = async () => {
      try {
        const update = await Updates.checkForUpdateAsync();
        if (update.isAvailable) await Updates.fetchUpdateAsync();
      } catch {
        // Offline devices retry on a later foreground visit.
      } finally {
        checking.current = false;
      }
    };
    void check();
  }, [canCheck, focused, foreground]);

  const show = Updates.isEnabled && visible && focused && foreground && !!pendingId && pendingId !== dismissedId;
  const error = !!pendingId && pendingId === restartErrorId;
  useEffect(() => {
    if (show && Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility(error ? restartErrorText : 'Update ready');
    }
  }, [error, pendingId, show]);

  if (!show) return null;

  const restart = async () => {
    if (restartInProgress.current || updates.isRestarting) return;
    restartInProgress.current = true;
    setRestartErrorId(undefined);
    try {
      await Updates.reloadAsync();
    } catch {
      restartInProgress.current = false;
      setRestartErrorId(pendingId);
    }
  };

  return <View collapsable={false} pointerEvents="box-none" style={[s.overlay, { top }]}>
    <Animated.View entering={enter} exiting={exit} style={s.dropdown}>
      <UpdateReadyBanner restarting={updates.isRestarting} error={error}
        onLater={() => setDismissedId(pendingId)} onRestart={() => void restart()} />
    </Animated.View>
  </View>;
}

const restartErrorText = 'Couldn’t restart. Try again or reopen the app later.';

export function UpdateReadyBanner({ restarting = false, error = false, onLater, onRestart }: {
  restarting?: boolean;
  error?: boolean;
  onLater: () => void;
  onRestart: () => void;
}) {
  return <View style={s.banner}>
    <View style={s.message}>
      <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={s.icon}>
        <Ionicons name="cloud-done-outline" size={22} color={brand.messagingAction} />
      </View>
      <View style={s.copy}>
        <Text accessibilityLiveRegion="polite" style={s.title}>Update ready</Text>
        <Text accessibilityLiveRegion="polite" style={s.detail}>{error ? restartErrorText : 'Restart 4M Padel to use it.'}</Text>
      </View>
    </View>
    <View style={s.actions}>
      <Pressable accessibilityRole="button" accessibilityLabel="Later, dismiss update banner"
        disabled={restarting} onPress={onLater} style={({ pressed }) => [s.button, pressed && s.pressed]}>
        <Text style={s.later}>Later</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{ busy: restarting, disabled: restarting }}
        disabled={restarting} onPress={onRestart} style={({ pressed }) => [s.button, s.restart, pressed && s.pressed]}>
        <Text style={s.restartLabel}>{restarting ? 'Restarting…' : 'Restart now'}</Text>
      </Pressable>
    </View>
  </View>;
}

const s = StyleSheet.create({
  overlay: { position: 'absolute', left: 12, right: 12, alignItems: 'center', zIndex: 1000 },
  dropdown: { width: '100%', maxWidth: 520 },
  banner: {
    padding: 12, gap: 6, backgroundColor: '#EAF1F8', borderWidth: 1, borderColor: '#CFDDEB', borderRadius: 16,
    boxShadow: '0 6px 18px rgba(22, 37, 31, 0.15)',
  },
  message: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  icon: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.elevated },
  copy: { flex: 1, gap: 2 },
  title: { color: brand.premium, fontSize: 16, fontWeight: '700' },
  detail: { color: brand.muted, fontSize: 13 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 },
  button: { minHeight: 44, minWidth: 44, paddingHorizontal: 14, paddingVertical: 8, justifyContent: 'center', alignItems: 'center', borderRadius: 22 },
  later: { color: brand.messagingAction, fontSize: 13, fontWeight: '700', textAlign: 'center' },
  restart: { backgroundColor: brand.elevated, borderColor: brand.messagingAction, borderWidth: 1 },
  restartLabel: { color: brand.messagingAction, fontSize: 13, fontWeight: '700', textAlign: 'center' },
  pressed: { opacity: 0.78 },
});
