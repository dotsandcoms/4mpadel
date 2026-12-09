import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('an open Coaches queue refreshes on focus and picks up later submissions while visible', async () => {
    const bundle = await build({
        stdin: {
            contents: `
                import React from 'react';
                import { createRoot } from 'react-dom/client';
                import CoachManager from './src/components/admin/CoachManager.jsx';
                createRoot(document.getElementById('root')).render(
                    <CoachManager onPendingCountChange={count => { window.pendingCount = count; }} />
                );
            `,
            loader: 'jsx',
            resolveDir: process.cwd(),
        },
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'iife',
        define: { 'process.env.NODE_ENV': '"test"' },
        plugins: [{
            name: 'coach-queue-fixture',
            setup(builder) {
                builder.onResolve({ filter: /(supabaseClient|useClubs)$/ }, args => ({
                    path: args.path.split('/').at(-1),
                    namespace: 'fixture',
                }));
                builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({
                    contents: args.path === 'useClubs'
                        ? 'const clubs = []; export const useClubs = () => ({ clubs, loading: false });'
                        : `
                            export const supabase = {
                                from(table) {
                                    if (table !== 'coach_applications') throw new Error('Unexpected table: ' + table);
                                    return {
                                        select() { return this; },
                                        order() {
                                            const result = { data: structuredClone(window.coachApplications), error: null };
                                            return {
                                                abortSignal: async () => result,
                                                then: resolve => Promise.resolve(result).then(resolve),
                                            };
                                        },
                                    };
                                },
                            };
                        `,
                }));
            },
        }],
    });

    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(7000);
        await page.setContent('<!doctype html><html><body><main id="root"></main></body></html>');
        await page.evaluate(() => {
            window.coachApplications = [];
            const setInterval = window.setInterval.bind(window);
            window.setInterval = (callback, delay, ...args) => {
                if (delay === 30_000) window.refreshQueue = callback;
                return setInterval(callback, delay, ...args);
            };
        });
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        await page.waitForFunction(() => window.pendingCount === 0);
        await page.select('select:first-of-type', 'pending');
        assert.match(await page.$eval('tbody', table => table.textContent), /No applications found/);

        await page.evaluate(() => {
            window.coachApplications.push({
                id: 1,
                full_name: 'First Applicant',
                email: 'first@example.com',
                status: 'pending',
                created_at: '2026-12-07T09:06:22Z',
            });
            window.dispatchEvent(new Event('focus'));
        });
        await page.waitForFunction(() => document.querySelector('tbody').textContent.includes('First Applicant'));
        assert.equal(await page.evaluate(() => window.pendingCount), 1);

        await page.evaluate(() => {
            window.coachApplications.unshift({
                id: 2,
                full_name: 'Second Applicant',
                email: 'second@example.com',
                status: 'pending',
                created_at: '2026-12-07T09:07:22Z',
            });
            window.refreshQueue();
        });
        await page.waitForFunction(() => document.querySelector('tbody').textContent.includes('Second Applicant'));
        assert.equal(await page.evaluate(() => window.pendingCount), 2);
        assert.equal(await page.$eval('select:first-of-type', filter => filter.value), 'pending');
    } finally {
        await browser.close();
    }
});
