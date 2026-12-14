/** @type {import('tailwindcss').Config} */
// NativeWind 4 mirrors the native palette in src/theme/tokens.ts.
module.exports = {
  content: ['./src/**/*.{js,jsx,ts,tsx}'],
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: {
        court: {
          page: '#F2F6FA', elevated: '#FFFFFF', surface: '#ECF2FC', panel: '#DDE9FF',
          ink: '#122F4A', muted: '#455977', faint: '#576B87', edge: '#D5E0F0',
          accent: '#1C5576', action: '#225A78', danger: '#B7352D', glass: '#E7F0FF',
        },
        padel: '#C9F442',
        // Near-black surface ramp, darkest to lightest.
        page: '#0a0a0a',
        elevated: '#141414',
        surface: '#181818',
        panel: '#1a1a1a',
        // Text
        premium: '#F8FAFC',
        muted: '#B4C2D4',
        faint: '#7A8BA3',
        danger: '#E68577',
        // Hairlines and glass edges
        edge: 'rgba(255,255,255,0.10)',
        glass: 'rgba(255,255,255,0.05)',
        // South African flag — used for federation and national context only.
        sa: {
          green: '#007749',
          yellow: '#FFB81C',
          blue: '#002395',
          red: '#DE3831',
        },
      },
      fontFamily: {
        // SF Pro Rounded is a system face on iOS; Nunito is bundled for Android.
        sans: ['Nunito', 'ui-rounded', 'system-ui'],
        rounded: ['ui-rounded', 'Nunito', 'system-ui'],
      },
    },
  },
  plugins: [],
};
