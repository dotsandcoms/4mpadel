import { Ionicons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { TournamentBracket } from './tournament-bracket';
import type { DrawMatch, DrawRound, DrawSection } from '@/lib/tournament-draw';
import { lightBrand as b } from '@/theme/tokens';

const minimumZoom = 0.3;
const maximumZoom = 2.5;
const zoomButtonSize = 44;
const controlsClearance = zoomButtonSize + 8;

function clampOffset(offset: number, viewport: number, content: number, zoom: number) {
  'worklet';
  return Math.max(Math.min(0, viewport - content * zoom), Math.min(0, offset));
}

export function ZoomableDraw({ section, renderMatch, onMatch }: {
  section: DrawSection;
  renderMatch: (match: DrawMatch) => ReactNode;
  onMatch: (match: DrawMatch, round: DrawRound) => void;
}) {
  const viewport = useSharedValue({ width: 0, height: 0 });
  const content = useSharedValue({ width: 0, height: 0 });
  const origin = useSharedValue({ x: 0, y: 0 });
  const zoom = useSharedValue(1);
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
    const next = Math.max(minimumZoom, Math.min(maximumZoom, scale));
    const ratio = next / start.zoom;
    setOrigin(x - (x - start.x) * ratio, y - (y - start.y) * ratio, next);
    zoom.value = next;
  }

  const pan = Gesture.Pan().maxPointers(1).minDistance(7)
    .onStart(() => { panStart.value = origin.value; })
    .onUpdate(event => setOrigin(panStart.value.x + event.translationX, panStart.value.y + event.translationY, zoom.value));
  const pinch = Gesture.Pinch()
    .onStart(() => { pinchStart.value = { ...origin.value, zoom: zoom.value }; })
    .onUpdate(event => setZoom(pinchStart.value.zoom * event.scale, event.focalX, event.focalY, pinchStart.value));
  const transform = useAnimatedStyle(() => ({
    transformOrigin: 'top left',
    transform: [{ translateX: origin.value.x }, { translateY: origin.value.y }, { scale: zoom.value }],
  }));
  const zoomBy = (factor: number) => setZoom(zoom.value * factor, viewport.value.width / 2, Math.max(0, viewport.value.height - controlsClearance) / 2,
    { ...origin.value, zoom: zoom.value });

  return <View style={styles.screen}>
    <GestureDetector gesture={Gesture.Simultaneous(pan, pinch)}>
      <Animated.View style={styles.viewport} onLayout={({ nativeEvent: { layout } }) => {
        viewport.value = { width: layout.width, height: layout.height };
        setOrigin(origin.value.x, origin.value.y, zoom.value);
      }}>
        <Animated.View style={[styles.canvas, transform]}>
          <TournamentBracket section={section} renderMatch={renderMatch} onMatch={onMatch} onLayout={({ nativeEvent: { layout } }) => {
            content.value = { width: layout.width, height: layout.height };
            setOrigin(origin.value.x, origin.value.y, zoom.value);
          }} />
        </Animated.View>
      </Animated.View>
    </GestureDetector>
    <View pointerEvents="box-none" style={styles.controls}>
      <Pressable accessibilityRole="button" accessibilityLabel="Zoom out" style={styles.button} onPress={() => zoomBy(0.8)}>
        <Ionicons name="remove" color={b.premium} size={23} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Reset zoom and position" style={styles.button}
        onPress={() => { zoom.value = 1; origin.value = { x: 0, y: 0 }; }}>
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
