import { createClient } from '@supabase/supabase-js';
import { PUBLIC_CLUB_STATUSES, PUBLIC_EVENT_SANCTIONS } from '../src/lib/public-directory.js';
import { SEARCH_PAGES, SITE_URL } from '../src/lib/search-metadata.js';

const publicPages = [
    '/', '/app', ...Object.keys(SEARCH_PAGES), '/clubs', '/federations', '/organisations',
    '/pro', '/pro/rankings', '/pro/results', '/pro/calendar',
    '/academy/coaches', '/academy/videos', '/contact', '/privacy-policy',
];
const pageSize = 500;

async function directoryPaths(path, query) {
    const paths = [];
    for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await query.range(offset, offset + pageSize - 1);
        if (error) throw error;
        for (const { slug } of data) {
            if (slug && slug !== '.' && slug !== '..') paths.push(`${path}/${encodeURIComponent(slug)}`);
        }
        if (data.length < pageSize) return paths;
    }
}

export async function buildSitemap(supabase) {
    const [events, clubs] = await Promise.all([
        directoryPaths('/calendar', supabase.from('calendar').select('slug')
            .neq('is_visible', false).or(PUBLIC_EVENT_SANCTIONS).not('slug', 'is', null).order('id')),
        directoryPaths('/clubs', supabase.from('clubs').select('slug')
            .in('status', PUBLIC_CLUB_STATUSES).not('slug', 'is', null).order('id')),
    ]);
    const paths = [...new Set([...publicPages, ...events, ...clubs])];
    const urls = paths.map(path => `  <url><loc>${SITE_URL}${path}</loc></url>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

export default async function handler(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        return res.status(405).end();
    }

    try {
        const url = process.env.VITE_SUPABASE_URL?.trim();
        const key = (process.env.VITE_SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_KEY)?.trim();
        const client = createClient(url, key, {
            auth: { autoRefreshToken: false, persistSession: false },
        });
        const xml = await buildSitemap(client);
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=900, stale-while-revalidate=3600');
        return req.method === 'HEAD' ? res.status(200).end() : res.status(200).send(xml);
    } catch (error) {
        console.error('Unable to build sitemap:', error.code || error.name);
        res.setHeader('Cache-Control', 'no-store');
        return res.status(503).end();
    }
}
