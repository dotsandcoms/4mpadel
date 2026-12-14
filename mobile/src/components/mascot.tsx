import { Image } from 'expo-image';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import Animated, {
  cancelAnimation, Easing, interpolate, type SharedValue, useAnimatedStyle,
  useSharedValue, withDelay, withTiming,
} from 'react-native-reanimated';

import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { lightBrand as brand } from '@/theme/tokens';

const artwork = {
  play: require('@/assets/mascot/play.webp'),
  world: require('@/assets/mascot/world.webp'),
  alerts: require('@/assets/mascot/alerts.webp'),
  team: require('@/assets/mascot/team.webp'),
  win: require('@/assets/mascot/win.webp'),
  wave: require('@/assets/mascot/wave.webp'),
  privacy: require('@/assets/mascot/privacy.webp'),
  cheer: require('@/assets/mascot/cheer.webp'),
  oops: require('@/assets/mascot/oops.webp'),
};

export type Pose = keyof typeof artwork;

// Eye centres, dimensions (percent of artwork) and local angle. Both eyes share
// one timeline so the gaze stays coordinated as the player moves.
type Eye = [number, number, number, number, number];
const eyes: Record<Pose, Eye[]> = {
  play: [[50.9, 38, 8.5, 11.9, -15], [65.8, 34.7, 7.4, 11.5, -20]],
  world: [[47.4, 42.4, 6.4, 9.2, -18], [59.2, 39.6, 5.9, 8.8, -18]],
  alerts: [[45.8, 37.7, 8.6, 11.9, -16], [60.1, 35.4, 7.5, 11.9, -16]],
  team: [[29.3, 36, 4.5, 9.4, -22], [36.8, 32.9, 3.8, 9.2, -22],
    [63.9, 33.5, 3.9, 9, 25], [71.7, 37.3, 4.4, 9.3, 28]],
  win: [[41.4, 40.9, 8.1, 10.9, -20], [55.5, 37.7, 7.3, 10.8, -18]],
  wave: [[39.4, 33.5, 8.3, 12.3, -7], [54.2, 32.1, 7.9, 12.4, -7]],
  oops: [[43.1, 33.9, 8.4, 12.6, 0], [57.3, 33.9, 8.4, 12.6, 0]],
  cheer: [[41, 32.2, 8.7, 12.7, 0]],
  privacy: [],
};

// Two points of interest per scene, in fractions of the eye. Look at the
// prop just before it moves, then let the player settle back on the viewer.
type Look = [start: number, end: number, x: number, y: number];
const glances: Record<Pose, Look[]> = {
  play: [[330, 1690, 0.2, -0.12], [2670, 3100, -0.1, 0.03]],
  world: [[270, 1430, -0.2, -0.17], [1600, 2110, -0.12, -0.12]],
  alerts: [[240, 730, 0.16, -0.07], [900, 2850, 0.2, 0.16]],
  team: [[260, 1070, 0.18, 0], [1280, 2040, 0.14, -0.16]],
  win: [[280, 1480, 0.18, -0.12]],
  wave: [[510, 930, 0.1, -0.06], [1880, 3110, -0.06, 0.15]],
  cheer: [[370, 1260, -0.1, 0.11]],
  oops: [[250, 1910, 0, 0.17], [2200, 2990, -0.08, 0.08]],
  privacy: [],
};

function MovingEye({ eye, width, height, time, pose }: {
  eye: Eye; width: number; height: number; time: SharedValue<number>; pose: Pose;
}) {
  const [cx, cy, w, h, tilt] = eye;
  const ew = width * w / 100;
  const eh = height * h / 100;
  // The second doubles player responds a fraction later.
  const partner = pose === 'team' && cx > 50;
  const looks = glances[pose];
  const delay = partner ? 180 : 0;
  const lid = useAnimatedStyle(() => {
    const start = looks[0][0];
    const end = looks[looks.length - 1][1];
    return {
      opacity: interpolate(time.value - delay, [start - 120, start, end + 170, end + 340], [0, 1, 1, 0], 'clamp'),
    };
  });
  const pupil = useAnimatedStyle(() => {
    const t = time.value - delay;
    let x = 0;
    let y = 0;
    for (const [start, end, dx, dy] of looks) {
      const weight = interpolate(t, [start, start + 115, end, end + 170], [0, 1, 1, 0], 'clamp');
      x += weight * dx;
      y += weight * dy;
    }
    return { transform: [{ translateX: ew * (partner ? -x : x) }, { translateY: eh * y }] };
  });
  return (
    <Animated.View style={[lid, {
      position: 'absolute', left: width * cx / 100 - ew / 2, top: height * cy / 100 - eh / 2,
      width: ew, height: eh, borderRadius: ew, overflow: 'hidden', transform: [{ rotate: `${tilt}deg` }],
      backgroundColor: '#D5E4FF', experimental_backgroundImage: 'linear-gradient(115deg, #6D87AD, #FAFCFF 48%, #A7BDDE)',
    }]}>
      <Animated.View style={[{
        width: ew, height: eh, borderRadius: ew, backgroundColor: '#091634',
        experimental_backgroundImage: 'linear-gradient(135deg, #253F70, #050E24 48%, #233864)',
      }, pupil]}>
        <View style={{ position: 'absolute', top: '13%', left: '39%', width: ew * 0.34, height: ew * 0.39, borderRadius: ew, backgroundColor: 'white' }} />
        <View style={{ position: 'absolute', bottom: '23%', right: '12%', width: ew * 0.1, height: ew * 0.14, borderRadius: ew, backgroundColor: '#AEC7EA' }} />
      </Animated.View>
    </Animated.View>
  );
}

// A rig describes which strips of the original artwork belong to a gesture.
// Each strip ends at a clear gap or joint. The rest of the character stays still.
type Strip = [top: number, bottom: number, left: number, right: number];
type Joint = {
  pivot: [number, number];
  strips: Strip[];
  times: number[];
  angles: number[];
};
const gestures: Partial<Record<Pose, Joint[]>> = {
  wave: [{
    pivot: [0.725, 0.365], strips: [[0, 0.5, 0.725, 1]],
    times: [0, 190, 440, 675, 900, 1160, 1390], angles: [0, -13, 16, -11, 9, -4, 0],
  }],
  play: [{
    pivot: [0.881, 0.137], strips: [[0, 0.23, 0.8, 1]],
    times: [520, 1810], angles: [0, 360],
  }, {
    pivot: [0.815, 0.38], strips: [[0.23, 0.47, 0.815, 1]],
    times: [1840, 2080, 2290, 2550, 2860], angles: [0, -10, 11, -6, 0],
  }],
  world: [{
    pivot: [0.224, 0.168],
    strips: [[0, 0.23, 0, 0.405], [0.23, 0.252, 0, 0.365], [0.252, 0.268, 0, 0.35], [0.268, 0.298, 0, 0.322]],
    times: [450, 1240, 1760, 2120], angles: [0, 35, -8, 0],
  }],
  alerts: [{
    pivot: [0.839, 0.191], strips: [[0, 0.338, 0.733, 1]],
    times: [580, 716, 900, 1060, 1205, 1340, 1470], angles: [0, -20, 14, -11, 6, -3, 0],
  }],
  team: [{
    pivot: [0.122, 0.506], strips: [[0.406, 0.6, 0, 0.122]],
    times: [320, 580, 795, 1060, 1320], angles: [0, 16, -6, 12, 0],
  }, {
    pivot: [0.872, 0.5], strips: [[0.406, 0.6, 0.872, 1]],
    times: [1030, 1270, 1460, 1750, 2030], angles: [0, -15, 7, -10, 0],
  }],
  win: [{
    pivot: [0.115, 0.42], strips: [[0, 0.341, 0, 0.171], [0.341, 0.42, 0, 0.152]],
    times: [390, 700, 1030, 1340, 1680], angles: [0, -17, 4, -9, 0],
  }],
};

function GestureLayer({ joint, time, width, height, children }: {
  joint: Joint; time: SharedValue<number>; width: number; height: number; children: ReactNode;
}) {
  const { pivot, times, angles } = joint;
  const movement = useAnimatedStyle(() => {
    const t = time.value;
    let i = 1;
    while (i < times.length - 1 && t > times[i]) i++;
    const phase = Math.max(0, Math.min(1, (t - times[i - 1]) / (times[i] - times[i - 1])));
    // Slow into changes of direction, with a longer follow-through for the spin.
    const mix = angles[i] === 360 ? 1 - (1 - phase) ** 3 : (1 - Math.cos(Math.PI * phase)) / 2;
    const angle = angles[i - 1] + (angles[i] - angles[i - 1]) * mix;
    return { transform: [{ rotate: `${angle}deg` }] };
  });
  return (
    <Animated.View style={[{
      position: 'absolute', inset: 0, transformOrigin: [pivot[0] * width, pivot[1] * height, 0],
    }, movement]}>
      {children}
    </Animated.View>
  );
}

function PlayerArt({ pose, width, height, time }: {
  pose: Pose; width: number; height: number; time: SharedValue<number>;
}) {
  const joints = gestures[pose] ?? [];
  const strips = joints.flatMap(joint => joint.strips);
  const picture = <Image source={artwork[pose]} cachePolicy="memory-disk" accessible={false} style={{ width, height }} />;

  function region([top, bottom, left, right]: Strip) {
    const x = Math.round(left * width);
    const y = Math.round(top * height);
    return (
      <View key={top} style={{
        position: 'absolute', left: x, top: y, overflow: 'hidden',
        width: Math.round(right * width) - x, height: Math.round(bottom * height) - y,
      }}>
        <View style={{ position: 'absolute', left: -x, top: -y }}>{picture}</View>
      </View>
    );
  }

  // Fill the gaps between the moving parts with the stationary texture.
  const stops = [...new Set([0, 1, ...strips.flatMap(([a, b]) => [a, b])])].sort((a, b) => a - b);
  return (
    <View pointerEvents="none" style={{ width, height }}>
      {joints.map(joint => (
        <GestureLayer key={joint.pivot[0]} joint={joint} time={time} width={width} height={height}>
          {joint.strips.map(region)}
        </GestureLayer>
      ))}
      {stops.slice(1).map((bottom, i) => {
        const top = stops[i];
        const band = strips.filter(([a, b]) => a <= top && b >= bottom);
        const left = band.find(strip => strip[2] === 0)?.[3] ?? 0;
        const right = band.find(strip => strip[3] === 1)?.[2] ?? 1;
        return region([top, bottom, left, right]);
      })}
      {eyes[pose].map(eye => (
        <MovingEye key={eye[0]} eye={eye} width={width} height={height} time={time} pose={pose} />
      ))}
    </View>
  );
}

export function Mascot({ pose, size, launch = false }: { pose: Pose; size?: number; launch?: boolean }) {
  const reduced = useReducedMotion();
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const time = useSharedValue(0);
  const replay = useCallback((delay: number) => {
    time.value = 0;
    // Finish the launch wave before the wordmark fades. On the other
    // screens wait for the horizontal transition before starting a gesture.
    const end = launch ? 1400 : 3500;
    const duration = launch ? 990 : end;
    time.value = withDelay(delay, withTiming(end, { duration, easing: Easing.linear }));
  }, [launch, time]);

  const still = reduced || pose === 'privacy';
  useEffect(() => {
    if (!still) replay(launch ? 0 : 400);
    return () => cancelAnimation(time);
  }, [pose, still, launch, replay, time]);

  const frame = size ? { width: size, height: size } : { flex: 1 };
  if (still) {
    return <Image source={artwork[pose]} contentFit="contain" style={frame} accessible={false} />;
  }
  const aspect = pose === 'team' ? 1.5 : 1;
  const width = size ?? Math.min(bounds.width, bounds.height * aspect);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Replay mascot animation"
      onPress={() => replay(0)}
      onLayout={size ? undefined : e => setBounds(e.nativeEvent.layout)}
      style={[frame, { justifyContent: 'center', alignItems: 'center' }]}>
      {width > 0 && <PlayerArt pose={pose} width={width} height={width / aspect} time={time} />}
    </Pressable>
  );
}

export function Wordmark({ width = 57 }: { width?: number }) {
  return (
    <Image
      source={require('@/assets/images/4m-logo.png')}
      style={{ width, height: width * 0.75 }}
      tintColor={brand.premium}
      contentFit="contain"
      accessibilityLabel="4M Padel"
    />
  );
}

/** Full-bleed court. The service line runs behind the player at every aspect ratio. */
export function Court({ children }: { children: ReactNode }) {
  const line = 'rgba(255,255,255,0.68)';
  return (
    <View style={{ flexGrow: 1, backgroundColor: brand.page }}>
      <View pointerEvents="none" style={{
        position: 'absolute', inset: 0, overflow: 'hidden',
        experimental_backgroundImage: `linear-gradient(160deg, ${brand.page} 6%, ${brand.court} 100%)`,
      }}>
        <View style={{
          position: 'absolute', top: '55%', left: '-25%', width: '150%', height: '95%',
          backgroundColor: 'rgba(56,155,246,0.13)', borderTopColor: line, borderTopWidth: 4,
          transform: [{ rotate: '-14deg' }],
        }}>
          <View style={{ position: 'absolute', left: '30%', height: '100%', width: 4, backgroundColor: line }} />
        </View>
      </View>
      {children}
    </View>
  );
}

export const sheet = {
  backgroundColor: brand.page,
  borderTopLeftRadius: 34,
  borderTopRightRadius: 34,
  marginTop: -34,
} as const;
