/** Native palette. Keep NativeWind's court colours aligned in tailwind.config.js. */

/** App loading/refresh feedback uses blue independently of event tier colours. */
export const loadingBlue = '#225A78';

export const brand = {
  /** The ball and sweatband accent. Pair this light fill with dark text. */
  padel: '#C9F442',
  padelSoft: 'rgba(201,244,66,0.6)',

  /** Surface ramp, darkest to lightest. */
  page: '#0a0a0a',
  elevated: '#141414',
  surface: '#181818',
  panel: '#1a1a1a',

  /** Text ramp. */
  premium: '#F8FAFC',
  muted: '#B4C2D4',
  /** Dimmer than muted, still ≥4.5:1 on page and elevated. */
  faint: '#7A8BA3',
  /** Field labels — neutral grey, not the blue-grey muted ramp. */
  label: '#D0D0D0',
  /** Empty-field hint. Neutral, ≥4.5:1 on elevated. */
  placeholder: '#A3A3A3',
  /** Errors and destructive copy. Not SA-flag red — that's national context only. */
  danger: '#E68577',

  /** Hairlines and glass edges — matches the web `.glass-panel` treatment. */
  edge: 'rgba(255,255,255,0.10)',
  glass: 'rgba(255,255,255,0.05)',

  /** National context only (federations, SA rankings). Never decorative. */
  sa: {
    green: '#007749',
    yellow: '#FFB81C',
    blue: '#002395',
    red: '#DE3831',
  },
} as const;

/**
 * Motion tokens. Durations and easings are lifted from the transitions.dev
 * catalogue so web and app feel like the same product — but they're consumed
 * by Reanimated worklets here, not CSS.
 */
export const motion = {
  duration: {
    instant: 120,
    fast: 200,
    base: 280,
    /** Staged reveals — onboarding cards, copy. 250–350ms, no bounce. */
    enter: 320,
    slow: 420,
  },
  /** Cubic-bezier control points, for Easing.bezier(...). */
  easing: {
    standard: [0.2, 0, 0, 1],
    decelerate: [0, 0, 0, 1],
    accelerate: [0.3, 0, 1, 1],
    spring: [0.34, 1.56, 0.64, 1],
  },
  /** Stagger interval for list and card entrances. */
  stagger: 45,
} as const;

/**
 * Accent `boxShadow` for Reanimated worklets. Alpha is quantized so JS never
 * interpolates `rgba(..., 7e-7)` — Reanimated's color parser rejects that.
 */
export function padelGlow(offsetY: number, blur: number, alpha: number): string {
  'worklet';
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 1000) / 1000;
  if (a <= 0) return 'none';
  return `0px ${offsetY}px ${blur}px rgba(201, 244, 66, ${a})`;
}

/** Court blue for actions, ink for copy, sky for surfaces and selected states. */
export const lightBrand = {
  ...brand,
  ice: '#A9DFFF',
  court: '#C0E1FF',
  page: '#F2F6FA',
  elevated: '#FFFFFF',
  surface: '#ECF2FC',
  warning: '#8A5300',
  warningSurface: '#FFF0CC',
  panel: '#DDE9FF',
  premium: '#122F4A',
  muted: '#455977',
  faint: '#576B87',
  label: '#213859',
  placeholder: '#60718B',
  danger: '#B7352D',
  edge: '#D5E0F0',
  glass: '#E7F0FF',
  accent: '#1C5576',
  messagingAction: loadingBlue,
  supportInk: '#72508E',
  supportTint: '#F1EBF6',
} as const;

function luminance(hex: string) {
  const [r, g, b] = [0, 2, 4]
    .map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

const navyLuminance = luminance(lightBrand.premium.slice(1));

/** Choose the higher contrast text for brand and SAPA tier fills. */
export function onAccent(fill: string) {
  const hex = fill.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return '#FFFFFF';
  const background = luminance(hex) + 0.05;
  return 1.05 / background >= background / (navyLuminance + 0.05) ? '#FFFFFF' : lightBrand.premium;
}
