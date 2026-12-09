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
  const organisation = /^\/organisations\/([^/?#]+)(?:[?#].*)?$/.exec(path);
  if (!options?.forceBrowser && organisation) {
    router.push({ pathname: '/organisations/[slug]', params: { slug: decodeURIComponent(organisation[1]) } });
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
    const query = new URL(siteUrl(path)).searchParams;
    router.push({ pathname: '/events/[id]', params: {
      id: decodeURIComponent(drawMatch[2]), tab: drawMatch[1] === 'results' ? 'Results' : 'Draws',
      ...(drawMatch[1] === 'native-draws' ? { drawSource: 'native' } : {}),
      ...(query.get('division') ? { division: query.get('division')! } : {}),
      ...(query.get('match') ? { match: query.get('match')! } : {}),
    } });
    return;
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
