import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { sharedCalendarCompetitionParams, sharedCompetitionTab } from './shared-links';
import { supabase } from './supabase';
import { isPublicMovedTournament, readTournamentHandover } from './tournament-handovers';
import { isPublicDrawEvent } from './event-draws';
import { rankedInPublicEventsEnabled } from './public-event-source';

/** Website is the share destination; event navigation stays native. */
export const SITE_ORIGIN = 'https://4mpadel.co.za';
let activeHandover: AbortController | undefined;

export function siteUrl(path: string) {
  const normalised = path.startsWith('/') ? path : `/${path}`;
  return `${SITE_ORIGIN}${normalised}`;
}

async function readMovedTournamentId(providerId: string, signal: AbortSignal) {
  try {
    const receipt = await readTournamentHandover(supabase, providerId, signal);
    if (receipt?.status !== 'moved' || !Number.isSafeInteger(Number(receipt.eventId))) return null;

    const { data: event, error } = await supabase.from('calendar')
      .select('id, is_manual, is_visible, is_league, is_quick_event, event_status, cancelled_at, registration_access, sanction_status, rankedin_id, rankedin_url')
      .eq('id', receipt.eventId).abortSignal(signal).maybeSingle();
    return !signal.aborted && !error && isPublicMovedTournament(event, receipt.eventId) ? receipt.eventId : null;
  } catch {
    return null;
  }
}

async function readLinkedPublicTournamentId(providerId: string, signal: AbortSignal) {
  try {
    const { data: event, error } = await supabase.from('calendar')
      .select('id, is_visible, is_league, event_status, cancelled_at, registration_access, sanction_status, rankedin_id')
      .eq('rankedin_id', providerId).abortSignal(signal).maybeSingle();
    if (signal.aborted || error || !event || event.is_league || !isPublicDrawEvent(event)
        || String(event.rankedin_id) !== providerId || !Number.isSafeInteger(Number(event.id)) || Number(event.id) <= 0) return null;
    return String(event.id);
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
      const movedId = await readMovedTournamentId(reference, controller.signal);
      const linkedId = !movedId && rankedInPublicEventsEnabled === false
        ? await readLinkedPublicTournamentId(reference, controller.signal) : null;
      clearTimeout(timeout);
      if (activeHandover !== controller) return;
      activeHandover = undefined;
      if (movedId) {
        router.push({ pathname: '/events/[id]', params: { id: movedId, tab, drawSource: 'native' } });
        return;
      }
      if (linkedId) {
        router.push({ pathname: '/events/[id]', params: { id: linkedId, tab } });
        return;
      }
      if (rankedInPublicEventsEnabled === false) {
        router.push({ pathname: '/calendar', params: { historical: 'unavailable' } });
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
    const selection = sharedCalendarCompetitionParams(path);
    router.push({ pathname: '/events/[id]', params: { id: decodeURIComponent(match[1]), ...selection } });
    return;
  }
  await WebBrowser.openBrowserAsync(siteUrl(path), {
    presentationStyle: WebBrowser.WebBrowserPresentationStyle.AUTOMATIC,
    controlsColor: '#27517B',
  });
}
