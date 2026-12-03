import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';

/** Website is the share destination; event navigation stays native. */
export const SITE_ORIGIN = 'https://4mpadel.co.za';

export function siteUrl(path: string) {
  const normalised = path.startsWith('/') ? path : `/${path}`;
  return `${SITE_ORIGIN}${normalised}`;
}

export async function openSitePath(path: string, options?: { forceBrowser?: boolean }) {
  const album = /^\/(?:gallery|media)\/([^/?#]+)(?:[?#].*)?$/.exec(path);
  if (!options?.forceBrowser && album) {
    router.push({ pathname: '/media/[id]', params: { id: decodeURIComponent(album[1]) } });
    return;
  }
  if (!options?.forceBrowser && /^\/(?:gallery|media)(?:[?#]|$)/.test(path)) {
    router.push('/media');
    return;
  }
  if (!options?.forceBrowser && /^\/players(?:[?#]|$)/.test(path)) {
    const id = new URL(siteUrl(path)).searchParams.get('id');
    if (id && /^\d+$/.test(id)) router.push({ pathname: '/players/[id]', params: { id } });
    else router.push('/players');
    return;
  }
  const balanceMatch = /^\/events\/pay-balance\?registrationId=([^&#]+)$/.exec(path);
  if (balanceMatch && !options?.forceBrowser) {
    router.push({ pathname: '/events/pay-balance', params: { registrationId: decodeURIComponent(balanceMatch[1]) } });
    return;
  }
  const payMatch = /^\/events\/register\?id=(\d+)&mode=pay$/.exec(path);
  if (payMatch && !options?.forceBrowser) {
    router.push({ pathname: '/events/register', params: { id: payMatch[1], mode: 'pay' } });
    return;
  }
  const drawMatch = /^\/(draws|native-draws|results)\/([^/?#]+)(?:[?#].*)?$/.exec(path);
  if (drawMatch && !options?.forceBrowser) {
    let reference: string | undefined;
    try { reference = decodeURIComponent(drawMatch[2]); } catch { /* Unparseable links stay on the website. */ }
    const nativeRoute = drawMatch[1] === 'native-draws';
    // Bare numeric legacy draw links are provider IDs. Let the website resolve their handover alias.
    if (reference && (nativeRoute || !/^\d+$/.test(reference))) {
      const query = new URL(siteUrl(path)).searchParams;
      const requestedTab = query.get('tab')?.toLowerCase();
      const results = requestedTab === 'results' || (requestedTab !== 'draws' && drawMatch[1] === 'results');
      router.push({ pathname: '/events/[id]', params: {
        id: reference, tab: results ? 'Results' : 'Draws',
        ...(nativeRoute ? { drawSource: 'native' } : {}),
        ...(query.get('draw') ? { drawChoice: query.get('draw')! } : {}),
        ...(query.get('division') ? { division: query.get('division')! } : {}),
        ...(query.get('match') ? { match: query.get('match')! } : {}),
      } });
      return;
    }
  }
  const match = /^\/calendar\/([^/?#]+)(?:[?#].*)?$/.exec(path);
  if (match && !options?.forceBrowser) {
    router.push({ pathname: '/events/[id]', params: { id: decodeURIComponent(match[1]) } });
    return;
  }
  await WebBrowser.openBrowserAsync(siteUrl(path), {
    presentationStyle: WebBrowser.WebBrowserPresentationStyle.AUTOMATIC,
    controlsColor: '#27517B',
  });
}
