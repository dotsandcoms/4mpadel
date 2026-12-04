import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { fetchProfileDetails } from '@/lib/profile-details';
import { homeFeedCache } from '@/lib/home-feed-cache';
import { fetchFeatured, fetchHappeningNow, fetchPendingPayments, fetchPlayer, fetchRecentResults, fetchSchedule } from '@/lib/home';
import { fetchFollowingFeed } from '@/lib/following-feed';
import { fetchPublicClubArea } from '@/lib/clubs';
import { fetchMediaAlbums } from '@/lib/media';
import { fetchPremierNews } from '@/lib/premier-news';
import { fetchProSnapshot } from '@/lib/pro-padel';
import { fetchPlayerMatches, type MatchLists } from '@/lib/matches';
import { fetchLiveTournaments } from '@/lib/pro-padel-live';
import { fetchHomeTourPresentation } from '@/lib/home-tour-presentation';
import { homeTourEvents } from '@/lib/home-feed';
import { useScreenActive } from './use-screen-active';

export type HomeSource = '4m' | 'international';
export type HomeResource<T> = { data: T | undefined; loading: boolean; error: boolean; refresh: (force?: boolean) => Promise<void> };
type Owner = { key: string; id: string | null; email: string };

function useHomeResource<T>(
  owner: Owner | undefined, active: boolean, key: string, ttl: number,
  fetcher: (onPreview?: (data: T) => void) => Promise<T>, enabled = true,
): HomeResource<T> {
  const [state, setState] = useState<{ owner?: string; key?: string; data?: T; loading: boolean; error: boolean }>({ loading: true, error: false });
  const generation = useRef(0), fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;
  const refresh = useCallback(async (force = false) => {
    if (!owner || !active || !enabled) return;
    const version = ++generation.current;
    const cached = ttl > 0 ? homeFeedCache.read<T>(owner.key, key) : undefined;
    setState({ owner: owner.key, key, data: cached, loading: cached === undefined, error: false });
    try {
      const data = ttl > 0
        ? await homeFeedCache.load(owner.key, key, ttl, () => fetchRef.current(), force)
        : await fetchRef.current(preview => {
          // The feed can show partial data while consumers of the settled value keep waiting.
          if (version === generation.current) setState({ owner: owner.key, key, data: preview, loading: true, error: false });
        });
      if (version === generation.current) setState({ owner: owner.key, key, data, loading: false, error: false });
    } catch {
      if (version === generation.current) setState({ owner: owner.key, key, data: cached, loading: false, error: true });
    }
  }, [owner?.key, active, enabled, key, ttl]);
  useEffect(() => {
    if (ttl === 0 && !active) {
      setState({ loading: true, error: false });
      return;
    }
    void refresh();
    return () => { generation.current++; };
  }, [active, refresh, ttl]);
  // Never paint an old account's data, including the render before the effect runs.
  const current = owner && state.owner === owner.key && state.key === key && (active || ttl > 0);
  return { data: current ? state.data : undefined, loading: enabled && (!current || state.loading), error: current ? state.error : false, refresh };
}

export function useHomeFeed(source: HomeSource, enabled = true) {
  const screenActive = useScreenActive();
  const active = screenActive && enabled;
  const [owner, setOwner] = useState<Owner>();
  useEffect(() => {
    let mounted = true, received = false;
    const receive = (user: { id: string; email?: string } | null) => {
      received = true;
      if (!mounted) return;
      const email = user?.email?.trim().toLowerCase() || '';
      const next = { id: user?.id ?? null, email, key: user ? `${user.id}:${email}` : 'guest' };
      homeFeedCache.setOwner(next.key);
      setOwner(current => current?.key === next.key ? current : next);
    };
    const { data } = supabase.auth.onAuthStateChange((_event, session) => receive(session?.user ?? null));
    void supabase.auth.getSession().then(({ data }) => { if (!received) receive(data.session?.user ?? null); })
      .catch(() => { if (!received) receive(null); });
    return () => { mounted = false; data.subscription.unsubscribe(); };
  }, []);
  const email = owner?.email ?? '';
  const signedIn = owner?.id != null && email !== '';
  const profile = useHomeResource(owner, screenActive, 'profile:sapa-main-v2', 60000, async () => {
    const player = await fetchPlayer(email, true);
    return player ? { ...player, winLoss: null } : null;
  }, signedIn);
  const clubId = String(profile.data?.club_id ?? ''), clubName = profile.data?.home_club?.trim() ?? '';
  const clubArea = useHomeResource(owner, screenActive, `home-club-area:${JSON.stringify([clubId, clubName])}`, 300000,
    () => fetchPublicClubArea(clubId, clubName), signedIn && !!(clubId || clubName));
  const completionPlayerId = profile.data?.id;
  const completion = useHomeResource(owner, screenActive, `profile-completion:${completionPlayerId ?? ''}`, 30000, async () => {
    if (!completionPlayerId) throw new Error('Profile is not ready.');
    const [details, identity] = await Promise.all([
      fetchProfileDetails(completionPlayerId),
      supabase.rpc('own_player_identity'),
    ]);
    if (identity.error) throw identity.error;
    return {
      birthDate: !!details?.date_of_birth,
      identity: Boolean(identity.data?.idNumber?.trim()),
      playtomic: details?.playtomic_no_profile === true || details?.playtomic_level != null && !!details?.playtomic_proof_path,
    };
  }, signedIn && !!completionPlayerId);
  const schedule = useHomeResource(owner, active, 'schedule', 60000, () => fetchSchedule(email, true), signedIn);
  const payments = useHomeResource(owner, active, 'payments', 60000, () => fetchPendingPayments(email, true), signedIn);
  const following = useHomeResource(owner, active, 'following', 45000, () => fetchFollowingFeed('all', 12), signedIn);
  const matchPlayerId = profile.data?.player_id_text ?? profile.data?.id;
  // A handover can retire provider fixtures between visits, even within the normal Home cache window.
  const matches = useHomeResource<MatchLists>(owner, active, `matches:${matchPlayerId ?? ''}:${profile.data?.rankedin_id ?? ''}`, 0,
    onNativeUpcoming => fetchPlayerMatches(profile.data?.rankedin_id, {
      localPlayerId: matchPlayerId, includeHistory: false, requireUpcoming: true, onNativeUpcoming,
    }),
    signedIn && !!matchPlayerId);
  const local = source === '4m';
  const spotlight = useHomeResource(owner, active, 'spotlight', 90000, () => fetchFeatured(true), local);
  const happening = useHomeResource(owner, active, 'happening', 60000, () => fetchHappeningNow(true), local);
  const results = useHomeResource(owner, active, 'results:all-divisions', 180000, () => fetchRecentResults(true), local);
  const media = useHomeResource(owner, active, 'media', 300000, () => fetchMediaAlbums(undefined, 6), local);
  const news = useHomeResource(owner, active, 'premier-news', 900000, () => fetchPremierNews().then(page => page.articles), !local);
  const tour = useHomeResource(owner, active, 'tour', 120000, () => fetchProSnapshot('tour'), !local);
  const fixtures = useHomeResource(owner, active, 'fixtures', 60000, () => fetchProSnapshot('fixtures'), !local);
  const live = useHomeResource(owner, active, 'live', 60000, fetchLiveTournaments, !local);
  const fip = useHomeResource(owner, active, 'fip', 3600000, () => fetchProSnapshot('fip-calendar'), !local);
  const presented = [...(live.data || []), ...homeTourEvents([...(fixtures.data?.tournament ? [fixtures.data.tournament] : []), ...(tour.data?.tournaments || [])])];
  const presentationIds = [...new Set(presented.filter(event => event.id > 0).map(event => event.id))].slice(0, 3);
  const tourPresentation = useHomeResource(owner, active, `tour-presentation:${presentationIds.join(',')}`, 900000, () => fetchHomeTourPresentation(presented), !local && signedIn && presentationIds.length > 0);
  useEffect(() => {
    if (!active || local) return;
    const timer = setInterval(() => { void live.refresh(true); }, 60000);
    return () => clearInterval(timer);
  }, [active, local, live.refresh]);
  const refresh = async () => {
    await Promise.allSettled([profile, clubArea, completion, schedule, payments, following, matches,
      ...(local ? [spotlight, happening, results, media] : [tour, fixtures, live, fip, news])].map(resource => resource.refresh(true)));
  };
  return { completion, owner, active, screenActive, signedIn, profile, clubArea, schedule, payments, following, matches, spotlight, happening, results, media, news, tour, fixtures, live, fip, tourPresentation, refresh };
}
