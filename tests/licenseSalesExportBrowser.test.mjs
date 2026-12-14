import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import ExcelJS from 'exceljs';
import puppeteer from 'puppeteer';

const origin = 'http://localhost';
const workbookType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const readError = 'The sales report is temporarily unavailable. Please try again.';

test('both licence export forms retry and download a real workbook even when new module assets are unavailable', async t => {
    const outdir = path.join(process.cwd(), 'synthetic-licence-export');
    const { outputFiles } = await build({
        stdin: { loader: 'jsx', resolveDir: process.cwd(), sourcefile: 'licence-export.jsx', contents: `
            import React from 'react';
            import { createRoot } from 'react-dom/client';
            import CurrentExport from './src/components/admin/LicenseFederationExport.jsx';
            import { LicenceFederationExport as NewExport } from './src/pages/admin-preview/PreviewLicenceSales.jsx';

            const fixture = window.fixture;
            fixture.read = async (name, args) => {
                fixture.reads.push([name, args]);
                if (!fixture.retry) throw new Error(${JSON.stringify(readError)});
                return {
                    from: args.p_from, to: args.p_to, license_year: args.p_license_year, type: args.p_type,
                    currency: 'ZAR', generated_at: '2025-12-31T10:00:00Z', total_sold: 1, priced_sales: 1,
                    gross_amount: 650, net_amount: 650, refund_amount: 0, review_count: 0,
                    rows: [{ sale_key: 'synthetic-sale-1', kind: 'new_full', purchased_on: '2025-03-05',
                        purchased_at: '2025-03-05T08:40:00Z', license_year: 2025, name: 'Fictional Player',
                        email: 'player@example.test', price: 650, net_amount: 650, refund_amount: 0 }],
                };
            };
            const props = { year: '2025', seasons: [{year: 2025}], onClose: () => {} };
            createRoot(document.getElementById('root')).render(location.pathname === '/current-admin'
                ? <CurrentExport {...props} />
                : <NewExport {...props} read={fixture.read} isCurrent={() => true} />);
        ` },
        bundle: true, splitting: true, format: 'esm', write: false, outdir, entryNames: 'entry', jsx: 'automatic',
        loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
        plugins: [{ name: 'synthetic-licence-reports', setup(builder) {
            builder.onResolve({ filter: /\/utils\/licenses(?:\.js)?$/ }, () => ({ path: 'licence-rpc', namespace: 'fixture' }));
            builder.onLoad({ filter: /^licence-rpc$/, namespace: 'fixture' }, () => ({
                contents: 'export const licenseRpc = (...args) => window.fixture.read(...args);',
            }));
        } }],
    });
    const modules = new Map(outputFiles.map(file => ['/' + path.relative(outdir, file.path), file.text]));
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());

    for (const surface of ['new-admin', 'current-admin']) {
        await t.test(surface, async () => {
            const page = await browser.newPage();
            page.setDefaultTimeout(6000);
            let blockModules = false;
            const requestedLateModules = [];
            const submit = 'form button.ap-primary, form button[type="submit"]';
            try {
                await page.setRequestInterception(true);
                page.on('request', request => {
                    const url = new URL(request.url());
                    if (url.origin !== origin) return request.abort();
                    if (url.pathname === '/' + surface) return request.respond({ contentType: 'text/html',
                        body: '<main id="root"></main><script type="module" src="/entry.js"></script>' });
                    if (!modules.has(url.pathname)) return request.abort();
                    if (blockModules) {
                        requestedLateModules.push(url.pathname);
                        return request.respond({ status: 404, contentType: 'text/plain', body: 'Simulated stale deployment asset' });
                    }
                    return request.respond({ contentType: 'text/javascript', body: modules.get(url.pathname) });
                });
                await page.evaluateOnNewDocument(() => {
                    const blobs = new Map();
                    const originalURL = URL.createObjectURL;
                    const originalClick = HTMLAnchorElement.prototype.click;
                    const originalDispatch = HTMLAnchorElement.prototype.dispatchEvent;
                    window.fixture = { reads: [], downloads: [], retry: false };
                    const record = link => window.fixture.downloads.push({ filename: link.download, blob: blobs.get(link.href) });
                    URL.createObjectURL = function (blob) {
                        const url = originalURL.call(URL, blob);
                        blobs.set(url, blob);
                        return url;
                    };
                    HTMLAnchorElement.prototype.click = function () {
                        if (this.download) record(this);
                        else originalClick.call(this);
                    };
                    HTMLAnchorElement.prototype.dispatchEvent = function (event) {
                        if (event.type !== 'click' || !this.download) return originalDispatch.call(this, event);
                        record(this);
                        return true;
                    };
                });
                await page.goto(`${origin}/${surface}`);
                await page.waitForSelector(submit);
                blockModules = true;
                await page.click(submit);
                await page.waitForSelector('[role="alert"]');
                assert.equal(await page.$eval('[role="alert"]', alert => alert.textContent), readError);
                assert.equal(await page.evaluate(() => window.fixture.downloads.length), 0);
                assert.equal(await page.$eval(submit, button => button.disabled), false);

                await page.evaluate(() => { window.fixture.retry = true; });
                await page.click(submit);
                await page.waitForFunction(firstError => window.fixture.downloads.length === 1
                    || (window.fixture.reads.length === 2 && document.querySelector('[role="alert"]')?.textContent !== firstError
                        && document.querySelector('[role="alert"]')), {}, readError);
                assert.deepEqual(requestedLateModules, [], 'a prepared form must export without requesting new modules');
                assert.equal(await page.$('[role="alert"]'), null);
                const delivery = await page.evaluate(async () => {
                    const { filename, blob } = window.fixture.downloads[0];
                    return { filename, type: blob.type, bytes: [...new Uint8Array(await blob.arrayBuffer())], reads: window.fixture.reads };
                });
                const args = { p_from: '2025-01-01', p_to: '2025-12-31', p_license_year: null, p_type: null };
                assert.deepEqual(delivery.reads, [['license_federation_sales_export', args], ['license_federation_sales_export', args]]);
                assert.equal(delivery.type, workbookType);
                assert.equal(delivery.filename, surface === 'new-admin'
                    ? '4M-federation-licence-sales-2025-01-01-2025-12-31.xlsx'
                    : '4M-federation-license-sales-2025-01-01-to-2025-12-31.xlsx');
                const workbook = new ExcelJS.Workbook();
                await workbook.xlsx.load(Buffer.from(delivery.bytes));
                assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ['Monthly summary', 'Price breakdown', 'License sales']);
                assert.equal(workbook.getWorksheet('Price breakdown').getCell('D8').value, 650);
                assert.equal(workbook.getWorksheet('License sales').getCell('C8').value, 'Fictional Player');
            } finally {
                await page.close();
            }
        });
    }
});
