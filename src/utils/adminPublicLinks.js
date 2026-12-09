import { FOURM_PUBLIC_ORIGIN } from '../constants/site.js';

const liveHost = new URL(FOURM_PUBLIC_ORIGIN).hostname;
const liveAliases = new Set(['4mpadel.vercel.app', '4madmin.vercel.app']);

export function rehearsalWebsiteOrigin(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const input = value.trim();
  let url;
  try { url = new URL(input); } catch { return null; }
  const host = url.hostname.replace(/\.+$/, '');
  if (url.protocol !== 'https:' || (input !== url.origin && input !== `${url.origin}/`)
    || host === liveHost || host.endsWith(`.${liveHost}`) || liveAliases.has(host)) return null;
  return url.origin;
}

const publicOrigin = import.meta.env?.VITE_ADMIN_REHEARSAL === true
  ? rehearsalWebsiteOrigin(import.meta.env.VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN)
  : FOURM_PUBLIC_ORIGIN;

export const adminPublicLink = path => publicOrigin ? `${publicOrigin}${path}` : null;
export const adminPublicEventUrl = slugOrId => slugOrId ? adminPublicLink(`/calendar/${encodeURIComponent(slugOrId)}`) : null;
