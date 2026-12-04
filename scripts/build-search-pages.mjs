import { readFile, rename, writeFile } from 'node:fs/promises';
import { SEARCH_PAGES, SOCIAL_METADATA } from '../src/lib/search-metadata.js';

function escapeHtml(value) {
    return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const index = await readFile('dist/index.html', 'utf8');
await Promise.all(['app', '404'].map(page => rename(`dist/src/features/app-landing/${page}.html`, `dist/${page}.html`)));
await Promise.all(Object.entries(SEARCH_PAGES).map(([path, metadata]) => {
    let html = index
        .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(metadata.title)}</title>`)
        .replace(/(<meta name="description" content=")[^"]*/, `$1${escapeHtml(metadata.description)}`)
        .replace('</head>', `  <link rel="canonical" href="${metadata.url}" data-search-canonical />\n</head>`);

    for (const [property, key] of Object.entries(SOCIAL_METADATA)) {
        html = html.replace(new RegExp(`(<meta property="${property}" content=")[^"]*`), `$1${escapeHtml(metadata[key])}`);
    }

    return writeFile(`dist${path}.html`, html);
}));
