import { useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { HOME_METADATA, SEARCH_PAGES, SOCIAL_METADATA } from '../lib/search-metadata.js';

function applyMetadata(metadata) {
    document.title = metadata.title;
    document.head.querySelector('meta[name="description"]')?.setAttribute('content', metadata.description);
    for (const [property, key] of Object.entries(SOCIAL_METADATA)) {
        document.head.querySelector(`meta[property="${property}"]`)?.setAttribute('content', metadata[key]);
    }
}

export default function SearchPageMetadata() {
    const { pathname } = useLocation();
    const metadata = SEARCH_PAGES[pathname.toLowerCase().replace(/\/+$/, '')];

    useLayoutEffect(() => {
        if (!metadata) return;

        const canonical = document.head.querySelector('link[data-search-canonical]') || document.createElement('link');
        canonical.rel = 'canonical';
        canonical.href = metadata.url;
        canonical.setAttribute('data-search-canonical', '');
        if (!canonical.isConnected) document.head.append(canonical);
        applyMetadata(metadata);

        return () => {
            canonical.remove();
            applyMetadata(HOME_METADATA);
        };
    }, [metadata]);

    return null;
}
