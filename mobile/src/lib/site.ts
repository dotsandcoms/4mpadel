import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { sharedCompetitionTab } from './shared-links';
import { supabase } from './supabase';
import { readTournamentHandovers } from './tournament-handovers';

/** Website is the share destination; event navigation stays native. */
export const SITE_ORIGIN = 'https://4mpadel.co.za';
let activeHandover: AbortController | undefined;

export function siteUrl(path: string) {
  const normalised = path.startsWith('/') ? path : `/${path}`;
  return `${SITE_ORIGIN}${normalised}`;
}

async function readMovedTournamentId(providerId: string, signal: AbortSignal) {
  try {
    const { handovers } = await readTournamentHandovers(supabase, [providerId], signal);
    const receipt = handovers.get(providerId);
    if (receipt?.status !== 'moved' || !Number.isSafeInteger(Number(receipt.eventId))) return null;

    const { data: event, error } = await supabase.from('calendar')
      .select('id, is_manual, is_visible, is_league, event_status, cancelled_at, registration_access, sanction_status, rankedin_id, rankedin_url')
      .eq('id', receipt.eventId).abortSignal(signal).maybeSingle();
    if (signal.aborted || error || !event || String(event.id) !== receipt.eventId || event.is_manual !== true
      || event.is_visible !== true || event.is_league || event.cancelled_at != null || event.rankedin_id || event.rankedin_url
      || ['draft', 'pending', 'private', 'withdrawn', 'cancelled', 'canceled', 'archived'].includes(String(event.event_status ?? '').toLowerCase())
      || (event.registration_access && event.registration_access !== 'public')
      || (event.sanction_status && event.sanction_status !== 'approved')) return null;
    return receipt.eventId;
  } catch {
    return null;
  }
}

export async function openSitePath(path: string, options?: { forceBrowser?: boolean }) {
  activeHandover?.abort();
  activeHandover = undefined;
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
    const query = new URL(siteUrl(path)).searchParams;
    const tab = sharedCompetitionTab(query.get('tab')) ?? (drawMatch[1] === 'results' ? 'Results' : 'Draws');
    // Numeric legacy links carry a RankedIn ID. Use the verified Calendar ID after handover.
    if (reference && !nativeRoute && /^\d+$/.test(reference)) {
      const controller = new AbortController();
      activeHandover = controller;
      const timeout = setTimeout(() => controller.abort(), 8000);
      const id = await readMovedTournamentId(reference, controller.signal);
      clearTimeout(timeout);
      if (activeHandover !== controller) return;
      activeHandover = undefined;
      if (id) {
        router.push({ pathname: '/events/[id]', params: { id, tab, drawSource: 'native' } });
        return;
      }
    }
    if (reference && (nativeRoute || !/^\d+$/.test(reference))) {
      router.push({ pathname: '/events/[id]', params: {
        id: reference, tab,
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
    const tab = sharedCompetitionTab(new URL(siteUrl(path)).searchParams.get('tab'));
    router.push({ pathname: '/events/[id]', params: { id: decodeURIComponent(match[1]), ...(tab ? { tab } : {}) } });
    return;
  }
  await WebBrowser.openBrowserAsync(siteUrl(path), {
    presentationStyle: WebBrowser.WebBrowserPresentationStyle.AUTOMATIC,
    controlsColor: '#27517B',
  });
}
