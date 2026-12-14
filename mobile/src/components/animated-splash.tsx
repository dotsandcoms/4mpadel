import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import Animated, {
  cancelAnimation, Easing, FadeOut, useAnimatedStyle, useSharedValue, withDelay, withTiming,
} from 'react-native-reanimated';

import { Mascot, Wordmark } from '@/components/mascot';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { lightBrand as brand } from '@/theme/tokens';

/** Start at the native splash's centre and size, then reveal the wordmark below.
 * The startup gate can keep this resting frame visible while restoring a session. */
export function AnimatedSplash({ onFinish }: { onFinish: () => void }) {
  const reduced = useReducedMotion();
  const reveal = useSharedValue(0);

  useEffect(() => {
    if (reduced) {
      onFinish();
      return;
    }
    reveal.value = withDelay(100, withTiming(1, { duration: 560, easing: Easing.out(Easing.cubic) }));
    const done = setTimeout(onFinish, 1100);
    return () => {
      clearTimeout(done);
      cancelAnimation(reveal);
    };
  }, [onFinish, reduced, reveal]);

  const mark = useAnimatedStyle(() => ({
    opacity: reveal.value,
    transform: [{ translateY: 136 - 14 * reveal.value }],
  }));

  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.page }]}
      exiting={reduced ? undefined : FadeOut.duration(200)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <Animated.View pointerEvents="none">
        <Mascot pose="wave" size={132} launch />
      </Animated.View>
      <Animated.View style={[{ position: 'absolute' }, mark]}>
        <Wordmark width={100} />
      </Animated.View>
    </Animated.View>
  );
}
