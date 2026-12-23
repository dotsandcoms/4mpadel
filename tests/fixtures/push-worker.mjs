import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const modules = {
    'npm:@supabase/supabase-js@2': 'export const createClient = () => fixture.client;',
    './messaging.ts': 'export const deliverMessagingPush = async () => {};',
    '../_shared/app-badge.ts': 'export const cachedAppBadge = async () => 2; export const appBadgeForToken = async () => 2;',
    './pro-match-alerts.ts': 'export const getLiveMatchIds = async () => []; export const refreshProMatchAlerts = async () => {};',
    './pro-live-score-auto.ts': 'export const refreshAutoScorePins = async () => {};',
    './pro-live-scores.ts': 'export const refreshPinnedScores = async () => {};',
    './following-activity.ts': 'export const refreshFollowingActivity = async () => {};',
    '../_shared/padel-api.ts': 'export const createPadelFetch = () => () => { throw new Error("Unexpected provider call"); };',
};

const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../../mobile/supabase/functions/deliver-push/index.ts', import.meta.url))],
    bundle: true, write: false, format: 'iife', tsconfigRaw: {},
    plugins: [{ name: 'push-worker-fixtures', setup(builder) {
        builder.onResolve({ filter: /.*/ }, args => Object.hasOwn(modules, args.path) ? { path: args.path, namespace: 'fixture' } : null);
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: modules[args.path] }));
    } }],
});

export function pushWorkerHandler({ client, fetch, warn, environment = {} }) {
    let handler;
    runInNewContext(outputFiles[0].text, {
        fixture: { client }, Response, AbortSignal, fetch,
        Deno: { env: { get: name => name === 'PUSH_WORKER_SECRET' ? 'fixture-secret' : environment[name] },
            serve: callback => { handler = callback; } },
        console: { warn },
    });
    return (authorization = 'Bearer fixture-secret') => handler(new Request('http://fixture.invalid/', {
        method: 'POST', headers: { Authorization: authorization },
    }));
}
