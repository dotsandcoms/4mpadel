import { LEGACY_ADMIN_PATH } from './adminRoutes.js';

const PUBLIC_EXACT = ['/app', '/reset-password', '/contact', '/rankings', '/privacy-policy'];

/** Match the same optional trailing slash and casing as React Router. */
export function isPrivacyPolicyRoute(pathname) {
    return /^\/privacy-policy\/*$/i.test(pathname);
}

/** Routes accessible without signing in */
export function isPublicRoute(pathname) {
    if (isPrivacyPolicyRoute(pathname)) return true;
    if (pathname === '/') return true;
    if (pathname === '/pro' || /^\/pro\/(rankings|following|results|calendar|compare)$/.test(pathname) || /^\/pro\/players\/\d+(?:\/[a-z0-9-]+)?$/.test(pathname)) return true;
    if (/^\/americano\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/?$/i.test(pathname)) return true;
    if (pathname === '/calendar' || pathname.startsWith('/calendar/')) return true;
    if (pathname === '/organisations' || pathname.startsWith('/organisations/')) return true;
    if (pathname === '/federations' || pathname.startsWith('/federations/')) return true;
    if (pathname === '/clubs' || pathname.startsWith('/clubs/')) return true;
    if (pathname === '/academy' || pathname.startsWith('/academy/')) return true;
    return PUBLIC_EXACT.includes(pathname);
}

export function isAdminPath(pathname) {
    return /^\/(admin|reports)(\/|$)/i.test(pathname)
        || pathname.toLowerCase().replace(/\/+$/, '') === LEGACY_ADMIN_PATH;
}

/** Member-only routes (modal / gate — excludes admin which has its own auth) */
export function requiresAuth(pathname) {
    if (isAdminPath(pathname)) {
        return false;
    }
    return !isPublicRoute(pathname);
}
