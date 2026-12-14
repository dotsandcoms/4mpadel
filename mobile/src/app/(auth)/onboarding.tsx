import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withDelay, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Court, Mascot, type Pose, sheet, Wordmark } from '@/components/mascot';
import { TournamentFollowPreview } from '@/components/onboarding-previews';
import { PressableScale } from '@/components/pressable-scale';
import { ObserveReady } from '@/components/observe-ready';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { hapticLight, hapticMedium } from '@/lib/haptics';
import { markOnboardingSeen } from '@/lib/onboarding';
import { lightBrand as brand, motion } from '@/theme/tokens';

const SLIDES = [
  {
    pose: 'play',
    title: 'Your next match',
    emphasis: 'starts here.',
    body: 'Find padel tournaments and leagues across South Africa and book your spot.',
  },
  {
    pose: 'world',
    title: 'Local players,',
    emphasis: 'global stars.',
    body: 'Follow your favourite players, from your home club to the pro tour.',
  },
  {
    pose: 'alerts',
    title: 'Stay in',
    emphasis: 'the loop.',
    body: 'Follow a tournament to get alerts when entries open, draws go live or match times change.',
  },
  {
    pose: 'team',
    title: 'Bring your',
    emphasis: 'partner.',
    body: 'Choose a partner and enter a tournament together in one go.',
  },
  {
    pose: 'win',
    title: 'See how you',
    emphasis: 'stack up.',
    body: 'Look back at your results and track your progress in the national rankings.',
  },
] satisfies { pose: Pose; title: string; emphasis: string; body: string }[];

export default function OnboardingScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { replay } = useLocalSearchParams<{ replay?: string }>();
  const reviewing = replay === '1' && router.canGoBack();
  const reduced = useReducedMotion();
  const [index, setIndex] = useState(0);
  const indexRef = useRef(0);
  const scrollRef = useRef<ScrollView>(null);
  indexRef.current = index;

  const direction = useSharedValue(1);
  const leaving = useRef(false);
  const goTo = useCallback((next: number) => {
    if (leaving.current || next < 0 || next >= SLIDES.length || next === indexRef.current) return;
    direction.value = next > indexRef.current ? 1 : -1;
    indexRef.current = next;
    setIndex(next);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    hapticLight();
  }, [direction]);
  const step = useCallback((dir: 1 | -1) => goTo(indexRef.current + dir), [goTo]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-24, 24])
        .failOffsetY([-20, 20])
        .onEnd((e) => {
          if ((e.translationX < -48 || e.velocityX < -500)) runOnJS(step)(1);
          else if ((e.translationX > 48 || e.velocityX > 500)) runOnJS(step)(-1);
        }),
    [step]
  );

  const leave = useCallback(
    (intent: 'signin' | 'signup') => {
      if (leaving.current) return;
      leaving.current = true;
      hapticMedium();
      if (reviewing) {
        router.back();
        return;
      }
      // Remember the introduction in the background. Storage must never block navigation.
      void markOnboardingSeen();
      router.replace(
        intent === 'signup' ? '/(auth)/sign-in?intent=signup' : '/(auth)/sign-in'
      );
    },
    [reviewing, router]
  );

  const advance = useCallback(() => {
    if (indexRef.current < SLIDES.length - 1) step(1);
    else leave('signup');
  }, [step, leave]);

  const isLast = index === SLIDES.length - 1;
  const slide = SLIDES[index];

  const { width, height, fontScale } = useWindowDimensions();
  const compact = height < 750 || width < 375;
  const heading = compact ? 33 : Math.min(42, width * 0.1);
  const titleStyle = {
    fontSize: heading, fontWeight: '800', lineHeight: Math.round(heading * 1.09),
    textAlign: 'center', letterSpacing: -1.3, color: brand.premium,
  } as const;
  const gutter = Math.max(22, (width - 440) / 2);
  const label = isLast ? (reviewing ? 'Done' : 'Build my player profile') : 'Next';

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: brand.page }}>
      <ObserveReady />
      <GestureDetector gesture={pan}>
        <View style={{ flex: 1 }}>
          <ScrollView
            ref={scrollRef}
            style={{ flex: 1 }}
            contentContainerStyle={{ flexGrow: 1 }}
            showsVerticalScrollIndicator={false}
            bounces={false}>
            <Court>
              <View style={{
                paddingTop: insets.top + 8, paddingHorizontal: 26,
                flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
              }}>
                <Wordmark />
                <Pressable
                  onPress={() => leave('signin')}
                  accessibilityRole="button"
                  accessibilityLabel={reviewing ? 'Close introduction' : 'Skip onboarding'}
                  style={{ minHeight: 44, minWidth: 48, justifyContent: 'center', alignItems: 'flex-end' }}>
                  <Text style={{ fontSize: 16, fontWeight: '600', color: brand.premium }}>{reviewing ? 'Close' : 'Skip'}</Text>
                </Pressable>
              </View>
              <View style={{
                flexGrow: 1, minHeight: compact ? 182 : 235, marginHorizontal: 20,
                marginTop: compact ? 4 : 12, marginBottom: compact ? 48 : 60,
              }}>
                <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center' }}>
                  <View style={{ height: '100%', width: '100%', maxHeight: 450, maxWidth: 480 }}>
                    <OnboardingMotion key={slide.pose} direction={direction} reduced={reduced} illustration>
                      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', marginBottom: slide.pose === 'alerts' ? 8 : 0 }}>
                        <View style={{ width: '85%', height: '85%' }}>
                          <Mascot pose={slide.pose} />
                        </View>
                      </View>
                      {slide.pose === 'alerts' && <TournamentFollowPreview />}
                    </OnboardingMotion>
                  </View>
                </View>
              </View>
            </Court>
            <View style={{ ...sheet, alignItems: 'center', paddingHorizontal: gutter, paddingTop: compact ? 4 : 10 }}>
              <View
                accessible
                accessibilityRole="adjustable"
                accessibilityLabel={`Onboarding, slide ${index + 1} of ${SLIDES.length}`}
                accessibilityValue={{ text: `Slide ${index + 1} of ${SLIDES.length}` }}
                accessibilityActions={[
                  { name: 'increment', label: 'Next slide' },
                  { name: 'decrement', label: 'Previous slide' },
                ]}
                onAccessibilityAction={(e) => {
                  if (e.nativeEvent.actionName === 'increment') step(1);
                  if (e.nativeEvent.actionName === 'decrement') step(-1);
                }}
                style={{ flexDirection: 'row', alignItems: 'center' }}>
                {SLIDES.map((s, i) => (
                  <Dot key={s.pose} active={i === index} reduced={reduced}
                    onPress={() => goTo(i)} label={`Go to slide ${i + 1} of ${SLIDES.length}`} />
                ))}
              </View>
              <OnboardingMotion key={`copy-${index}`} direction={direction} reduced={reduced} delay={60}>
                <View accessible accessibilityRole="header" accessibilityLiveRegion="polite"
                  accessibilityLabel={`${slide.title} ${slide.emphasis}`}>
                  <Text style={titleStyle}>{slide.title}</Text>
                  <View style={{ alignSelf: 'center' }}>
                    <View style={{
                      position: 'absolute', left: -4, right: -4, bottom: '7%', height: '35%',
                      backgroundColor: brand.ice, borderRadius: 5, transform: [{ rotate: '-2deg' }],
                    }} />
                    <Text style={titleStyle}>{slide.emphasis}</Text>
                  </View>
                </View>
                <Text style={{
                  textAlign: 'center', color: brand.muted, marginTop: compact ? 10 : 15,
                  fontSize: compact ? 16 : 17, lineHeight: compact ? 22 : 25, maxWidth: 346,
                  minHeight: (compact ? 66 : 75) * fontScale,
                }}>{slide.body}</Text>
              </OnboardingMotion>
            </View>
          </ScrollView>
        </View>
      </GestureDetector>

      <View style={{ paddingHorizontal: gutter, paddingBottom: insets.bottom + 6, paddingTop: compact ? 10 : 20 }}>
        <PressableScale
          onPress={advance}
          accessibilityRole="button"
          accessibilityLabel={label}
          style={{
            flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
            backgroundColor: brand.ice, borderRadius: 18, minHeight: 58, padding: 14,
          }}>
          <Text style={{ fontSize: 18, fontWeight: '700', color: brand.premium, flexShrink: 1 }}>{label}</Text>
          <Ionicons name="arrow-forward" size={22} color={brand.premium} accessible={false} />
        </PressableScale>
        {reviewing ? <View style={{ height: compact ? 48 : 54 }} /> : <Pressable
          onPress={() => leave('signin')}
          accessibilityRole="button"
          accessibilityLabel="Sign in"
          style={{ marginTop: compact ? 4 : 10, minHeight: 44, justifyContent: 'center' }}>
          <Text style={{ fontSize: 15, color: brand.muted, textAlign: 'center' }}>
            Already have an account? <Text style={{ fontWeight: '700', color: brand.premium }}>Sign in</Text>
          </Text>
        </Pressable>}
      </View>
    </GestureHandlerRootView>
  );
}

function Dot({
  active,
  reduced,
  onPress,
  label,
}: {
  active: boolean;
  reduced: boolean;
  onPress: () => void;
  label: string;
}) {
  const style = useAnimatedStyle(() => ({
    width: reduced
      ? active
        ? 26
        : 8
      : withTiming(active ? 26 : 8, { duration: motion.duration.base }),
    opacity: reduced
      ? active
        ? 1
        : 0.3
      : withTiming(active ? 1 : 0.3, { duration: motion.duration.base }),
  }));

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={{ height: 44, minWidth: active ? 36 : 24, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View style={[style, { height: 8, borderRadius: 4, backgroundColor: brand.messagingAction }]} />
    </Pressable>
  );
}

/** Separate layers keep artwork and copy moving together without replacing the whole screen. */
function OnboardingMotion({ children, direction, reduced, delay = 0, illustration = false }: {
  children: ReactNode; direction: SharedValue<number>; reduced: boolean; delay?: number; illustration?: boolean;
}) {
  const { width } = useWindowDimensions();
  const entering = useMemo(() => () => {
    'worklet';
    const distance = reduced ? 0 : width * (illustration ? 0.8 : 0.22) * direction.value;
    return {
      initialValues: { opacity: reduced ? 1 : 0, transform: [{ translateX: distance }] },
      animations: {
        opacity: withDelay(reduced ? 0 : delay, withTiming(1, { duration: reduced ? 0 : 300 })),
        transform: [{ translateX: withDelay(reduced ? 0 : delay, withTiming(0, { duration: reduced ? 0 : 460, easing: Easing.out(Easing.cubic) })) }],
      },
    };
  }, [width, illustration, direction, reduced, delay]);
  const exiting = useMemo(() => () => {
    'worklet';
    return {
      initialValues: { opacity: 1, transform: [{ translateX: 0 }] },
      animations: {
        opacity: withTiming(0, { duration: reduced ? 0 : 160 }),
        transform: [{ translateX: withTiming(reduced ? 0 : -direction.value * width * (illustration ? 0.45 : 0.12), { duration: reduced ? 0 : 240, easing: Easing.in(Easing.cubic) }) }],
      },
    };
  }, [width, illustration, direction, reduced]);
  return <Animated.View style={illustration ? { flex: 1 } : undefined} entering={entering} exiting={exiting}>{children}</Animated.View>;
}
