import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSitemap } from '../api/sitemap.js';
import { SEARCH_PAGES, SITE_URL } from '../src/lib/search-metadata.js';
import { isPublicRoute } from '../src/utils/routeAccess.js';

const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url)));
const robots = readFileSync(new URL('../public/robots.txt', import.meta.url), 'utf8');
const appPage = readFileSync(new URL('../src/features/app-landing/app.html', import.meta.url), 'utf8');

test('www redirects the homepage and deep links to the canonical host', () => {
    const [home, deepLinks] = config.redirects;
    assert.deepEqual(home, {
        source: '/',
        has: [{ type: 'host', value: 'www.4mpadel.co.za' }],
        destination: `${SITE_URL}/`,
        permanent: true,
    });
    assert.deepEqual(deepLinks, {
        source: '/:path*',
        has: home.has,
        destination: `${SITE_URL}/:path*`,
        permanent: true,
    });
});

test('search pages have separate canonicals and are exposed by exact build routes', () => {
    assert.equal(config.trailingSlash, false);
    for (const [path, metadata] of Object.entries(SEARCH_PAGES)) {
        assert.equal(metadata.url, SITE_URL + path);
        assert.deepEqual(config.rewrites.find(rule => rule.source === path), {
            source: path,
            destination: `${path}.html`,
        });
    }
    const [rankings, calendar] = Object.values(SEARCH_PAGES);
    assert.notEqual(rankings.title, calendar.title);
    assert.notEqual(rankings.description, calendar.description);
});

test('the app download URL serves crawlable store links and a canonical', () => {
    assert.equal(config.rewrites.find(rule => rule.source === '/app')?.destination, '/app.html');
    assert.match(appPage, /<link rel="canonical" href="https:\/\/4mpadel\.co\.za\/app">/);
    assert.match(appPage, /href="https:\/\/apps\.apple\.com\/za\/app\/4m-padel\/id6820909181"/);
    assert.match(appPage, /href="https:\/\/play\.google\.com\/store\/apps\/details\?id=com\.fourmpadel\.app/);
});

test('publishing rules keep the privacy-policy route case insensitive', () => {
    const policyRewrite = config.rewrites.find(rule => rule.source.startsWith('/:policy('));
    const matcher = new RegExp(`^/${policyRewrite.source.slice('/:policy'.length)}$`);
    assert.equal(policyRewrite.destination, '/index.html');
    assert.ok(matcher.test('/privacy-policy'));
    assert.ok(matcher.test('/Privacy-Policy'));
    assert.ok(!matcher.test('/privacy-policy/private'));
});

test('sitemap reads only listed rows and includes canonical public URLs from every page', async () => {
    const calls = [];
    const supabase = {
        from(table) {
            assert.ok(['calendar', 'clubs'].includes(table));
            const query = {
                async range(start, end) {
                    calls.push([table, 'range', start, end]);
                    if (table === 'calendar' && start === 0) {
                        return { data: Array.from({ length: 500 }, (_, i) => ({ slug: `event-${i}` })) };
                    }
                    return { data: [{ slug: table === 'calendar' ? 'last & final' : 'padel-club' }, { slug: '.' }] };
                },
            };
            for (const name of ['select', 'neq', 'or', 'not', 'order', 'in']) {
                query[name] = (...args) => {
                    calls.push([table, name, ...args]);
                    return query;
                };
            }
            return query;
        },
    };

    const xml = await buildSitemap(supabase);
    const urls = [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map(([, value]) => new URL(value));
    assert.equal(urls.length, 517);
    assert.ok(urls.every(url => url.origin === SITE_URL && isPublicRoute(url.pathname)));
    assert.ok(urls.some(url => url.pathname === '/calendar/event-0'));
    assert.ok(urls.some(url => url.pathname === '/calendar/last%20%26%20final'));
    assert.ok(urls.some(url => url.pathname === '/clubs/padel-club'));
    assert.ok(urls.some(url => url.pathname === '/app'));
    assert.ok(calls.some(call => JSON.stringify(call) === '["calendar","neq","is_visible",false]'));
    assert.ok(calls.some(call => JSON.stringify(call) === '["calendar","or","sanction_status.eq.approved,sanction_status.is.null"]'));
    assert.ok(calls.some(call => JSON.stringify(call) === '["clubs","in","status",["published","4m_approved","4m_premium"]]'));
    assert.ok(calls.some(call => JSON.stringify(call) === '["calendar","range",500,999]'));
    assert.match(robots, /^Sitemap: https:\/\/4mpadel\.co\.za\/sitemap\.xml$/m);
});
