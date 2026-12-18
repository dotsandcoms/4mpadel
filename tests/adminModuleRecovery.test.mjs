import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('Admin recovers missing workspace modules only after a deployment', { timeout: 35000 }, async t => {
  // Exercise the actual entry and error boundary with a lazy page and no account.
  const { outputFiles } = await build({
    entryPoints: ['src/admin.jsx'], bundle: true, write: false, format: 'esm', jsx: 'automatic',
    loader: { '.css': 'empty' }, external: ['/assets/*'], define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'admin-fixture', setup(builder) {
      builder.onLoad({ filter: /\/web-monitoring\.js$/ }, () => ({ contents: 'export function reportWebError() {}' }));
      builder.onLoad({ filter: /\/HostedAdminReview\.jsx$/ }, () => ({ loader: 'jsx', contents: `
        import { lazy, Suspense } from 'react';
        const Help = lazy(() => import('/assets/HelpRequestsWorkspace-test.js'));
        export default function Admin() { return <Suspense><Help /></Suspense>; }
      ` }));
    } }],
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const target = 'https://example.test/admin/help?event=42#queue';
  const html = version => `<div id="root"></div><script type="module" src="/assets/admin-${version}.js"></script>`;

  async function open(scenario) {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    const counts = { documents: 0, checks: 0 };
    if (scenario === 'storage blocked') {
      await page.evaluateOnNewDocument(() => {
        Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Storage blocked', 'SecurityError'); } });
      });
    }
    await page.setRequestInterception(true);
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (request.isNavigationRequest()) {
        counts.documents++;
        const stale = counts.documents === 1 || scenario === 'stale after reload';
        return void request.respond({ contentType: 'text/html', body: html(stale ? 'old' : 'new') });
      }
      if (pathname === '/admin') {
        counts.checks++;
        if (scenario === 'check failed') return void request.abort();
        return void request.respond({ contentType: 'text/html', body: html(scenario === 'same build' ? 'old' : 'new') });
      }
      if (pathname.startsWith('/assets/admin-')) {
        return void request.respond({ contentType: 'text/javascript', body: outputFiles[0].text });
      }
      if (pathname === '/assets/HelpRequestsWorkspace-test.js') {
        const renderError = scenario === 'render error';
        if (!renderError && (counts.documents === 1 || scenario === 'stale after reload')) {
          return void request.respond({ status: 404 });
        }
        const body = renderError ? 'export default function Help() { throw new TypeError("Failed to fetch"); }'
          : 'export default function Help() { return "Help requests"; }';
        return void request.respond({ contentType: 'text/javascript', body });
      }
      void request.abort();
    });
    await page.goto(target, { waitUntil: 'domcontentloaded' });
    return { page, counts };
  }

  const updated = await open('new build');
  await updated.page.waitForFunction(() => document.body.innerText === 'Help requests');
  assert.equal(updated.page.url(), target);
  assert.deepEqual(updated.counts, { documents: 2, checks: 1 });

  const repeated = await open('stale after reload');
  await repeated.page.waitForSelector('.hosted-review-gate button');
  assert.deepEqual(repeated.counts, { documents: 2, checks: 1 });

  const current = await open('same build');
  await current.page.waitForSelector('.hosted-review-gate button');
  assert.deepEqual(current.counts, { documents: 1, checks: 1 });
  await current.page.click('.hosted-review-gate button');
  await current.page.waitForFunction(() => document.body.innerText === 'Help requests');
  assert.equal(current.page.url(), target);

  for (const scenario of ['check failed', 'storage blocked']) {
    const { page, counts } = await open(scenario);
    await page.waitForSelector('.hosted-review-gate button');
    assert.equal(counts.documents, 1, scenario);
  }

  const unrelated = await open('render error');
  await unrelated.page.waitForFunction(() => document.body.innerText.includes('Application Error'));
  assert.deepEqual(unrelated.counts, { documents: 1, checks: 0 });
});
