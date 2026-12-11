import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { freeOrganiserRehearsalIdentity, organiserReviewIdentity, paidRehearsalIdentity, publicRehearsalPaths } from '../src/utils/publicRehearsalEvent.js';
import { adminReviewTarget, rehearsalHostingConfig, verifyReviewArtifacts } from './build-admin-review.mjs';
import { stagingProject } from '../src/utils/adminRehearsalTarget.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const entry = 'tournament-rehearsal.html';
const usage = `Usage: npm run build:paid-rehearsal-public -- RUN YYYY-MM-DD EVENT_ID --project ${stagingProject}\n       npm run build:paid-rehearsal-public -- --organiser-review --project ${stagingProject}\n       npm run build:paid-rehearsal-public -- --free-organiser-rehearsal RUN START_DATE END_DATE EVENT_ID --project ${stagingProject}`;

export async function buildPublicTournamentRehearsal(args, env, { outputDir } = {}) {
    if (args.at(-2) !== '--project' || args.at(-1) !== stagingProject) throw new Error(usage);
    const fixture = args.length === 3 && args[0] === '--organiser-review' ? organiserReviewIdentity
        : args.length === 7 && args[0] === '--free-organiser-rehearsal' ? freeOrganiserRehearsalIdentity(...args.slice(1, 5))
        : args.length === 5 ? paidRehearsalIdentity(...args.slice(0, 3)) : null;
    if (!fixture) throw new Error(usage);
    const target = adminReviewTarget(['--rehearsal', stagingProject], {
        VITE_SUPABASE_URL: env.VITE_SUPABASE_URL,
        VITE_SUPABASE_ANON_KEY: env.VITE_SUPABASE_ANON_KEY,
    });
    const routes = publicRehearsalPaths(fixture);
    await mkdir(outputDir ? resolve(outputDir) : resolve(root, '.tmp'), { recursive: true });
    const directory = outputDir ? resolve(outputDir) : await mkdtemp(resolve(root, '.tmp/tournament-public-'));
    if ((await readdir(directory)).length) throw new Error('Use an empty directory for the public rehearsal build.');

    const clientPath = resolve(root, 'src/lib/tournamentRehearsalSupabase.js');
    await build({
        root,
        configFile: false,
        publicDir: false,
        envDir: false,
        envPrefix: [],
        esbuild: { tsconfigRaw: '{}' },
        plugins: [react(), {
            name: 'rehearsal-public-client-only',
            enforce: 'pre',
            resolveId(source) {
                // The fixture view disables profile navigation. Keep its integrations out of this build.
                if (/^(?:\.{1,2}\/)+components\/PlayerModal(?:\.jsx)?$/.test(source)) return '\0rehearsal-profile-disabled';
            },
            load(id) {
                if (id === '\0rehearsal-profile-disabled') return 'export default function RehearsalProfileDisabled() { return null; }';
            },
            generateBundle(_options, bundle) {
                const excluded = ['src/supabaseClient.js', 'src/components/PlayerModal.jsx', 'src/hooks/useRankedin.js']
                    .map(source => resolve(root, source));
                if (Object.values(bundle).some(asset => asset.type === 'chunk'
                    && excluded.some(source => asset.modules[source]?.renderedLength > 0))) {
                    this.error('The public rehearsal included a signed-in or external player integration.');
                }
            },
        }],
        resolve: { alias: [{ find: /^(?:(?:\.{1,2}\/)+|@\/)supabaseClient(?:\.js)?$/, replacement: clientPath }] },
        define: {
            __TOURNAMENT_REHEARSAL__: JSON.stringify(fixture),
            __TOURNAMENT_REHEARSAL_CONNECTION__: JSON.stringify({ url: target.url, key: target.key }),
        },
        build: { outDir: directory, emptyOutDir: false, sourcemap: false, rollupOptions: { input: resolve(root, entry) } },
    });

    const { policy, vercel } = rehearsalHostingConfig(target.url, {
        routes, entry: '/' + entry, realtime: false,
    });
    const filename = resolve(directory, entry);
    const html = (await readFile(filename, 'utf8')).replace('<head>',
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
    await writeFile(filename, html);
    await writeFile(resolve(directory, 'vercel.json'), JSON.stringify(vercel, null, 2));
    await writeFile(resolve(directory, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
    if (!await verifyReviewArtifacts(directory, target, env) || !html.includes('noindex') || !html.includes('Content-Security-Policy')
        || html.includes('/src/') || html.includes('serviceWorker')) {
        throw new Error('The compiled public rehearsal did not verify its isolated connection and entry.');
    }
    return { directory, path: routes[0] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    try {
        if (args.length === 1 && args[0] === '--help') console.log(usage);
        else console.log(JSON.stringify(await buildPublicTournamentRehearsal(args, process.env), null, 2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
