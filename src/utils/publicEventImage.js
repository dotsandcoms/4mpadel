import { getEventImage } from './imageUtils.js';

export const rankedInPublicEventsEnabled = import.meta.env?.VITE_PUBLIC_RANKEDIN_EVENTS !== 'false';

export function isRankedinHostedImage(image) {
    try {
        const host = new URL(image, 'https://4mpadel.co.za').hostname.replace(/\.+$/, '');
        return /(?:^|\.)rankedin\.com$|^rankedin[^.]*\.(?:[^.]+\.)*azurefd\.net$|^rankedin\.ladesk\.com$/i.test(host);
    } catch {
        return false;
    }
}

export function publicEventAsset(url) {
    return url && (rankedInPublicEventsEnabled || !isRankedinHostedImage(url)) ? url : undefined;
}

export function getPublicEventImage(event, { hideRankedin = false } = {}) {
    const filter = hideRankedin || !rankedInPublicEventsEnabled
        ? url => !isRankedinHostedImage(url)
        : undefined;
    return getEventImage(event, filter);
}
