const idPattern = /^[1-9]\d*$/;
const fixtureIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type SharedLinkDestination = `/players/${string}` | `/events/${string}` | `/clubs/${string}`
  | `/pro/tournament/${string}?tab=matches` | '/rankings?view=Discover' | '/rankings?view=Rankings' | '/calendar?circuit=pro';
let pendingLink: SharedLinkDestination | null = null;

export function sharedCompetitionTab(tab: string | null) {
  const name = tab?.toLowerCase();
  if (name === 'draws') return 'Draws';
  if (name === 'results') return 'Results';
  if (name === 'order-of-play' || name === 'order of play') return 'Order of Play';
}

export function sharedCalendarCompetitionParams(path: string) {
  const [beforeHash] = path.split('#', 1);
  const queryStart = beforeHash.indexOf('?');
  if (queryStart < 0) return {};

  // React Native's URL parser drops the rest of a query value after a second equals sign.
  const tabs: string[] = [];
  const fixtures: string[] = [];
  for (const field of beforeHash.slice(queryStart + 1).split('&')) {
    const separator = field.indexOf('=');
    const rawKey = separator < 0 ? field : field.slice(0, separator);
    let key: string;
    try { key = decodeURIComponent(rawKey); } catch { continue; }
    if (key !== 'tab' && key !== 'match') continue;
    const values = key === 'tab' ? tabs : fixtures;
    const rawValue = separator < 0 ? '' : field.slice(separator + 1);
    try { values.push(decodeURIComponent(rawValue.replace(/\+/g, ' '))); } catch { values.push(''); }
  }
  const linkTab = tabs[0] ?? null;
  const tab = linkTab?.toLowerCase() === 'fixtures' ? 'Draws' : sharedCompetitionTab(linkTab);
  const match = (tab === 'Draws' || tab === 'Order of Play') && tabs.length === 1 && fixtures.length === 1 && fixtureIdPattern.test(fixtures[0])
    ? fixtures[0].toLowerCase() : undefined;
  return { ...(tab ? { tab } : {}), ...(match ? { match } : {}) };
}

export function sharedLinkDestination(path: string): SharedLinkDestination | null {
  try {
    const url = new URL(path);
    if (url.origin !== 'https://4mpadel.co.za' || url.username || url.password) return null;

    if (url.pathname === '/players') {
      const id = url.searchParams.get('id') ?? '';
      return idPattern.test(id) ? `/players/${id}` : '/rankings?view=Discover';
    }
    if (url.pathname === '/rankings') return '/rankings?view=Rankings';

    if (url.pathname === '/pro/results') {
      const proEvent = url.searchParams.get('event') ?? '';
      return idPattern.test(proEvent) ? `/pro/tournament/${proEvent}?tab=matches` : '/calendar?circuit=pro';
    }

    // Only accept public event and club slugs, not account or payment routes.
    const event = /^\/calendar\/([\w-]+)\/?$/.exec(url.pathname);
    if (event) {
      const { tab, match } = sharedCalendarCompetitionParams(path);
      return `/events/${event[1]}${tab ? `?tab=${encodeURIComponent(tab)}` : ''}${match ? `&match=${match}` : ''}`;
    }
    const club = /^\/clubs\/([\w-]+)\/?$/.exec(url.pathname);
    if (club) return `/clubs/${club[1]}`;
    return null;
  } catch {
    return null;
  }
}

export function deferSharedLink(path: SharedLinkDestination) {
  pendingLink = path;
}

export function consumeSharedLink() {
  const path = pendingLink;
  pendingLink = null;
  return path;
}
