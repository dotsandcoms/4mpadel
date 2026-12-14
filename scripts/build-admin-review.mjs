import { build, loadEnv } from 'vite';
import { readFile, readdir, copyFile, mkdir, writeFile, unlink } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { rehearsalWebsiteOrigin } from '../src/utils/adminPublicLinks.js';
import { isFictionalRehearsalEventId, stagingProject } from '../src/utils/adminRehearsalTarget.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const liveProject = 'uzglrpbixubfijvjbtgz';

export function adminReviewTarget(args, env) {
  const rehearsal = args.length > 0;
  const project = rehearsal ? args[1] : liveProject;
  if (rehearsal && (args.length !== 2 || args[0] !== '--rehearsal' || !/^[a-z0-9]{20}$/.test(project) || project === liveProject)) {
    throw new Error('Use --rehearsal followed by the isolated Supabase project reference.');
  }
  const url = String(env.VITE_SUPABASE_URL || '').trim();
  if (url !== `https://${project}.supabase.co`) throw new Error(rehearsal
    ? 'The rehearsal Supabase URL must exactly match the selected isolated project.'
    : 'Admin review must point to the existing 4M Supabase project.');
  const key = String(env.VITE_SUPABASE_ANON_KEY || env.VITE_SUPABASE_KEY || '').trim();
  let publicKey = /^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && key.length > 30;
  if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(key)) {
    try {
      const claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString());
      publicKey = claims.role === 'anon' && claims.ref === project;
    } catch { /* Malformed legacy key. */ }
  }
  if (!publicKey) throw new Error('A public anon or publishable Supabase key is required for the selected project.');
  if (!rehearsal) return { rehearsal, url, key };
  const configuredOrigin = String(env.VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN || '').trim();
  const publicOrigin = rehearsalWebsiteOrigin(configuredOrigin);
  if (configuredOrigin && (!publicOrigin || new URL(publicOrigin).hostname.replace(/\.+$/, '') === new URL(url).hostname)) {
    throw new Error('Set VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN to the isolated public website’s HTTPS origin.');
  }
  const fixedPairEvent = String(env.VITE_ADMIN_REHEARSAL_FIXED_PAIR_EVENT_ID || '').trim();
  if (fixedPairEvent && (project !== stagingProject || !isFictionalRehearsalEventId(fixedPairEvent))) {
    throw new Error('Set VITE_ADMIN_REHEARSAL_FIXED_PAIR_EVENT_ID to the enrolled 4M Padel Staging event ID.');
  }
  return { rehearsal, url, key, publicOrigin, ...(fixedPairEvent && { fixedPairEvent }) };
}

export function rehearsalHostingConfig(url, {
  routes = ['/', '/admin-preview/:path*'], entry = '/admin-rehearsal.html', realtime = true, privateDrawFrame = false,
} = {}) {
  const policy = [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:",
    `img-src 'self' data: blob: ${url}`, `connect-src ${url}${realtime ? ` ${url.replace('https:', 'wss:')}` : ''}`,
    "frame-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'none'",
  ].join('; ');
  const privacyHeaders = [
    { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
    { key: 'Cache-Control', value: 'private, no-store' },
  ];
  const headers = [{
    source: privateDrawFrame ? '/((?!private-draw-rehearsal(?:/|$)).*)' : '/(.*)',
    headers: [...privacyHeaders, { key: 'Content-Security-Policy', value: `${policy}; frame-ancestors 'self'` }],
  }];
  if (privateDrawFrame) {
    // The generated draw frame has its own network-denying CSP and inline bundle.
    headers.push({
      source: '/private-draw-rehearsal/:path*',
      headers: [...privacyHeaders, { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" }],
    });
  }
  return {
    policy,
    vercel: {
      framework: null,
      buildCommand: null,
      installCommand: null,
      headers,
      rewrites: routes.map(source => ({ source, destination: entry })),
    },
  };
}

// This boundary applies to both Admin and public rehearsal static artifacts.
export async function verifyReviewArtifacts(output, target, env) {
  const files = await readdir(output, { recursive: true, withFileTypes: true });
  const privateValues = Object.entries(env).filter(([name, value]) =>
    /TOKEN|PASSWORD|SECRET|SERVICE_ROLE|PRIVATE_KEY/.test(name) && typeof value === 'string' && value.length >= 8)
    .map(([, value]) => value);
  let targetConfigured = false;
  for (const file of files) {
    if (!file.isFile()) continue;
    if (!/\.(?:js|css|html|json|txt|png|jpg|jpeg|webp|svg|woff2?)$/.test(file.name) || /^(?:\.env|auth\.json|project\.json|package)/.test(file.name) || file.name.endsWith('.map')) {
      throw new Error(`Unexpected deployment artifact: ${file.name}`);
    }
    if (/\.(?:js|css|html|json|txt)$/.test(file.name)) {
      const text = await readFile(`${file.parentPath}/${file.name}`, 'utf8');
      if (privateValues.some(value => text.includes(value)) || /sb_secret_[A-Za-z0-9_-]{20,}/.test(text)) {
        throw new Error('A private credential was found in the compiled artifact. Deployment is blocked.');
      }
      if (target.rehearsal && text.includes(liveProject)) throw new Error('The rehearsal artifact contains a live database reference.');
      if (file.name.endsWith('.js') && text.includes(target.url) && text.includes(target.key)) targetConfigured = true;
    }
  }
  return targetConfigured;
}

async function buildAdminReview(args, env) {
  const target = adminReviewTarget(args, env);
  const output = new URL(target.rehearsal ? '../.tmp/admin-rehearsal/' : '../dist-admin-review/', import.meta.url);
  const config = { configFile: fileURLToPath(new URL('../vite.admin-review.config.js', import.meta.url)) };
  if (target.rehearsal) {
    // The inherited Vite configuration can opt into source map uploads.
    delete process.env.SENTRY_AUTH_TOKEN;
    config.build = { outDir: fileURLToPath(output), sourcemap: false };
    config.envDir = false;
    config.define = {
      'import.meta.env.VITE_ADMIN_REHEARSAL': 'true',
      'import.meta.env.VITE_ADMIN_REHEARSAL_FIXED_PAIR_EVENT_ID': JSON.stringify(target.fixedPairEvent || ''),
      'import.meta.env.VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN': JSON.stringify(target.publicOrigin),
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(target.url),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(target.key),
      'import.meta.env.VITE_SUPABASE_KEY': '""',
    };
  }
  await import('./build-private-draw-rehearsal.mjs');
  await build(config);
  await mkdir(new URL('private-draw-rehearsal/', output), { recursive: true });
  await copyFile(new URL('../public/private-draw-rehearsal/index.html', import.meta.url), new URL('private-draw-rehearsal/index.html', output));
  await writeFile(new URL('robots.txt', output), 'User-agent: *\nDisallow: /\n');

  const builtEntry = new URL('admin-review.html', output);
  let html = await readFile(builtEntry, 'utf8');
  if (target.rehearsal) {
    const { policy, vercel } = rehearsalHostingConfig(target.url, { privateDrawFrame: true });
    html = html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`)
      .replace('4M Admin · Live review', '4M Admin · Isolated rehearsal')
      .replace('4M Padel admin review. Existing admin account required; connected to the live 4M database.', '4M Padel rehearsal with an isolated test database.');
    await writeFile(new URL('admin-rehearsal.html', output), html);
    await unlink(builtEntry);
    await writeFile(new URL('vercel.json', output), JSON.stringify(vercel, null, 2));
  } else {
    await copyFile(new URL('../admin-review.vercel.json', import.meta.url), new URL('vercel.json', output));
  }

  const targetConfigured = await verifyReviewArtifacts(output, target, env);
  if (html.includes('/src/') || !html.includes('noindex') || html.includes('serviceWorker')) throw new Error('Review entry failed publication checks.');
  if (target.rehearsal && (!targetConfigured || !html.includes('4M Admin · Isolated rehearsal') || !html.includes('Content-Security-Policy'))) {
    throw new Error('The compiled rehearsal did not verify its test connection and entry.');
  }
  console.log(target.rehearsal
    ? 'Isolated Admin rehearsal artifact verified in .tmp/admin-rehearsal.'
    : '4madmin static artifact verified. Live project selected; public key only. No migrations or backend deployments.');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const env = { ...(args.length ? {} : loadEnv('production', root, '')), ...process.env };
  await buildAdminReview(args, env);
}
