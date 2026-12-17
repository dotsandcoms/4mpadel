import { Ionicons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { TournamentBracket, type MatchFrame } from './tournament-bracket';
import type { DrawMatch, DrawRound, DrawSection } from '@/lib/tournament-draw';
import { lightBrand as b } from '@/theme/tokens';

const fitMargin = 8;
const maximumZoom = 2.5;
const zoomButtonSize = 44;
const controlsClearance = zoomButtonSize + 8;

function clampOffset(offset: number, viewport: number, content: number, zoom: number) {
  'worklet';
  const remaining = viewport - content * zoom;
  return remaining >= 0 ? remaining / 2 : Math.max(remaining, Math.min(0, offset));
}

export function ZoomableDraw({ section, matchId, renderMatch, onMatch }: {
  matchId?: string;
  section: DrawSection;
  renderMatch: (match: DrawMatch) => ReactNode;
  onMatch: (match: DrawMatch, round: DrawRound) => void;
}) {
  const viewport = useSharedValue({ width: 0, height: 0 });
  const content = useSharedValue({ width: 0, height: 0 });
  const origin = useSharedValue({ x: 0, y: 0 });
  const zoom = useSharedValue(1);
  const fitZoom = useSharedValue(0);
  const focus = useSharedValue<MatchFrame | null>(null);
  const adjusted = useSharedValue(false);
  const panStart = useSharedValue({ x: 0, y: 0 });
  const pinchStart = useSharedValue({ x: 0, y: 0, zoom: 1 });

  function setOrigin(x: number, y: number, scale: number) {
    'worklet';
    origin.value = {
      x: clampOffset(x, viewport.value.width, content.value.width, scale),
      y: clampOffset(y, Math.max(0, viewport.value.height - controlsClearance), content.value.height, scale),
    };
  }

  function setZoom(scale: number, x: number, y: number, start: { x: number; y: number; zoom: number }) {
    'worklet';
    if (!fitZoom.value) return;
    adjusted.value = true;
    const next = Math.max(fitZoom.value, Math.min(maximumZoom, scale));
    const ratio = next / start.zoom;
    setOrigin(x - (x - start.x) * ratio, y - (y - start.y) * ratio, next);
    zoom.value = next;
  }

  useAnimatedReaction(() => {
    const { width, height } = viewport.value;
    const size = content.value;
    const availableWidth = width - 2 * fitMargin;
    const availableHeight = height - controlsClearance - 2 * fitMargin;
    if (availableWidth <= 0 || availableHeight <= 0 || !size.width || !size.height) return null;
    return { fit: Math.min(1, availableWidth / size.width, availableHeight / size.height), frame: focus.value };
  }, (layout, previous) => {
    if (!layout) return;
    const { fit: nextFit, frame } = layout;
    const previousFit = previous?.fit;
    fitZoom.value = nextFit;
    // Personal links frame the actual card with room to see its next round.
    // Keep tracking it while the cards measure, until the player takes over.
    if (frame && !adjusted.value) {
      const scale = Math.max(nextFit, Math.min(1, viewport.value.width * 0.57 / frame.width,
        (viewport.value.height - controlsClearance) / frame.height));
      setOrigin(-frame.left * scale, -frame.top * scale, scale);
      zoom.value = scale;
      return;
    }
    // Keep the overview fitted as the cards finish measuring. Preserve an intentional zoom.
    const next = !previousFit || zoom.value === previousFit ? nextFit : Math.max(nextFit, zoom.value);
    setOrigin(origin.value.x, origin.value.y, next);
    zoom.value = next;
  });

  const pan = Gesture.Pan().maxPointers(1).minDistance(7)
    .onStart(() => { panStart.value = origin.value; })
    .onUpdate(event => {
      adjusted.value = true;
      setOrigin(panStart.value.x + event.translationX, panStart.value.y + event.translationY, zoom.value);
    });
  const pinch = Gesture.Pinch()
    .onStart(() => { pinchStart.value = { ...origin.value, zoom: zoom.value }; })
    .onUpdate(event => setZoom(pinchStart.value.zoom * event.scale, event.focalX, event.focalY, pinchStart.value));
  const transform = useAnimatedStyle(() => ({
    opacity: fitZoom.value ? 1 : 0,
    transformOrigin: 'top left',
    transform: [{ translateX: origin.value.x }, { translateY: origin.value.y }, { scale: zoom.value }],
  }));
  const zoomBy = (factor: number) => setZoom(zoom.value * factor, viewport.value.width / 2, Math.max(0, viewport.value.height - controlsClearance) / 2,
    { ...origin.value, zoom: zoom.value });

  return <View style={styles.screen}>
    <GestureDetector gesture={Gesture.Simultaneous(pan, pinch)}>
      <Animated.View style={styles.viewport} onLayout={({ nativeEvent: { layout } }) => {
        viewport.value = { width: layout.width, height: layout.height };
      }}>
        <Animated.View style={[styles.canvas, transform]}>
          <TournamentBracket section={section} matchId={matchId} onMatchLayout={frame => { focus.value = frame; }} renderMatch={renderMatch} onMatch={onMatch} onLayout={({ nativeEvent: { layout } }) => {
            content.value = { width: layout.width, height: layout.height };
          }} />
        </Animated.View>
      </Animated.View>
    </GestureDetector>
    <View pointerEvents="box-none" style={styles.controls}>
      <Pressable accessibilityRole="button" accessibilityLabel="Zoom out" style={styles.button} onPress={() => zoomBy(0.8)}>
        <Ionicons name="remove" color={b.premium} size={23} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Fit full draw" style={styles.button}
        onPress={() => {
          if (!fitZoom.value) return;
          adjusted.value = true;
          setOrigin(0, 0, fitZoom.value);
          zoom.value = fitZoom.value;
        }}>
        <Ionicons name="scan-outline" color={b.premium} size={21} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Zoom in" style={styles.button} onPress={() => zoomBy(1.25)}>
        <Ionicons name="add" color={b.premium} size={23} />
      </Pressable>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, minHeight: 0 },
  viewport: { flex: 1, overflow: 'hidden' },
  canvas: { position: 'absolute', top: 0, left: 0 },
  controls: { position: 'absolute', bottom: 2, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 6 },
  button: { width: zoomButtonSize, height: zoomButtonSize, alignItems: 'center', justifyContent: 'center', backgroundColor: b.elevated, borderColor: b.edge, borderWidth: 1, borderRadius: 12 },
});
