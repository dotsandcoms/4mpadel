import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { sentryVitePlugin } from '@sentry/vite-plugin'
import path from 'path'
import { fileURLToPath } from 'node:url'

const projectDirectory = path.dirname(fileURLToPath(import.meta.url))
const uploadSentrySourceMaps = Boolean(process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT)

// Vercel routes direct Admin requests to a dedicated entry. Mirror that
// behaviour for local development and production build previews.
function adminEntry(server) {
  server.middlewares.use((req, res, next) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === '/admin/draw-lab' && server.config.command === 'serve' && !server.config.isPreview) return next()
    if (/^\/admin\/?$/.test(url.pathname) && url.searchParams.has('tab')) {
      res.writeHead(307, { Location: '/admin-legacy' + url.search })
      return res.end()
    }
    if (/^\/admin(?:\/|$)/.test(url.pathname)) req.url = '/admin.html' + url.search
    next()
  })
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    { name: 'admin-entry', configureServer: adminEntry, configurePreviewServer: adminEntry },
    uploadSentrySourceMaps && sentryVitePlugin({
      authToken: process.env.SENTRY_AUTH_TOKEN,
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      url: process.env.SENTRY_URL,
      telemetry: false,
      sourcemaps: { filesToDeleteAfterUpload: ['./dist/**/*.map'] },
    }),
  ],
  build: {
    sourcemap: uploadSentrySourceMaps ? 'hidden' : false,
    rollupOptions: {
      input: {
        index: path.resolve(projectDirectory, 'index.html'),
        admin: path.resolve(projectDirectory, 'admin.html'),
        app: path.resolve(projectDirectory, 'src/features/app-landing/app.html'),
        notFound: path.resolve(projectDirectory, 'src/features/app-landing/404.html'),
      },
    },
  },
  // Shared API helpers also serve the native app. Web builds must not load
  // Expo's tsconfig or require mobile dependencies to transpile those files.
  esbuild: { tsconfigRaw: '{}' },
  // Expose only browser-safe settings; local maintenance scripts also use server credentials.
  envPrefix: [
    'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_SUPABASE_KEY',
    'VITE_YOUTUBE_API_KEY', 'VITE_GOOGLE_MAPS_API_KEY', 'VITE_PAYSTACK_PUBLIC_KEY',
    'VITE_POSTHOG_PROJECT_TOKEN', 'VITE_POSTHOG_HOST', 'VITE_SENTRY_DSN', 'VITE_TELEMETRY_ENV',
  ],
  resolve: {
    dedupe: ['react', 'react-dom', 'react-helmet-async', 'react-router-dom'],
    alias: {
      '@': path.resolve(projectDirectory, './src'),
      '@burkcorp/reactmath': path.resolve(projectDirectory, './reactmath-package'),
    },
  },
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'react-helmet-async',
    ],
  },
})
