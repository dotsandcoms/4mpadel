import { eventPromotionCutoff, subscribeToEventPromotionCutoff } from '@/lib/event-publication';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { supabase } from '@/lib/supabase';
import { fetchProfileStats } from '@/lib/profile';
import { fetchProfileDetails } from '@/lib/profile-details';
import { homeFeedCache } from '@/lib/home-feed-cache';
import { fetchFeatured, fetchHappeningNow, fetchPendingPayments, fetchPlayer, fetchRecentResults, fetchSchedule } from '@/lib/home';
import { fetchClubFavourites } from '@/lib/club-favourites';
import { fetchNotificationSnapshot } from '@/lib/notification-read-state';
import { fetchHomeFixtures } from '@/lib/home-fixtures';
import { fetchHomeClubEntries } from '@/lib/home-club-entries';
import { fetchFollowedTournamentMatches, recentFollowedTournamentIds } from '@/lib/event-activity';
import { fetchFollowingFeed } from '@/lib/following-feed';
import { fetchPublicClubArea } from '@/lib/clubs';
import { fetchMediaAlbums } from '@/lib/media';
import { fetchPremierNews } from '@/lib/premier-news';
import { fetchProSnapshot } from '@/lib/pro-padel';
import { fetchLiveTournaments } from '@/lib/pro-padel-live';
import { fetchHomeTourPresentation } from '@/lib/home-tour-presentation';
import { homeTourEvents } from '@/lib/home-feed';
import { useScreenActive } from './use-screen-active';

export type HomeSource = '4m' | 'international';
export type HomeResource<T> = { data: T | undefined; loading: boolean; error: boolean; refresh: (force?: boolean) => Promise<void> };
export type Owner = { key: string; id: string | null; email: string };

export function useHomeResource<T>(owner: Owner | undefined, active: boolean, key: string, ttl: number, fetcher: () => Promise<T>, enabled = true): HomeResource<T> {
  const [state, setState] = useState<{ owner?: string; key?: string; data?: T; loading: boolean; error: boolean }>({ loading: true, error: false });
  const generation = useRef(0), fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;
  const refresh = useCallback(async (force = false) => {
    if (!owner || !active || !enabled) return;
    const version = ++generation.current;
    const cached = homeFeedCache.read<T>(owner.key, key);
    setState({ owner: owner.key, key, data: cached, loading: cached === undefined, error: false });
    try {
      const data = await homeFeedCache.load(owner.key, key, ttl, () => fetchRef.current(), force);
      if (version === generation.current) setState({ owner: owner.key, key, data, loading: false, error: false });
    } catch {
      if (version === generation.current) setState({ owner: owner.key, key, data: cached, loading: false, error: true });
    }
  }, [owner?.key, active, enabled, key, ttl]);
  useEffect(() => {
    void refresh();
    return () => { generation.current++; };
  }, [refresh]);
  // Never paint an old account's data, including the render before the effect runs.
  const current = owner && state.owner === owner.key && state.key === key;
  const data = current ? state.data : owner && enabled ? homeFeedCache.read<T>(owner.key, key) : undefined;
  return { data, loading: enabled && data === undefined && (!current || state.loading), error: current ? state.error : false, refresh };
}

export function useHomeOwner() {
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
  return owner;
}

export function usePlayerOverview(owner: Owner | undefined, screenActive: boolean) {
  const email = owner?.email ?? '';
  const userId = owner?.id;
  const signedIn = userId != null && email !== '';
  const profile = useHomeResource(owner, screenActive, 'profile:sapa-main-v2', 60000, async () => {
    const player = await fetchPlayer(email, true);
    return player ? { ...player, winLoss: null } : null;
  }, signedIn);
  const player = profile.data;
  const career = useHomeResource(owner, screenActive, `profile:career:${player?.id}:${player?.rankedin_id}`, 60000,
    () => player ? fetchProfileStats(player) : Promise.resolve(null), !!player?.rankedin_id);
  return { email, userId, signedIn, profile, career };
}

export function useHomeFeed(source: HomeSource, enabled = true, unified = false) {
  const screenActive = useScreenActive();
  const active = screenActive && enabled;
  const owner = useHomeOwner();
  const { email, userId, signedIn, profile, career } = usePlayerOverview(owner, screenActive);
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
  const following = useHomeResource(owner, active, unified ? 'home-activity' : 'following', 45000,
    () => fetchFollowingFeed('all', unified ? 40 : 12), signedIn);
  const tournamentIds = unified ? recentFollowedTournamentIds(following.data?.items ?? []) : [];
  const tournamentUpdates = useHomeResource(owner, active, `home-tournament-matches:${tournamentIds.join(',')}`, 90000,
    () => fetchFollowedTournamentMatches(tournamentIds), unified && signedIn && tournamentIds.length > 0);
  const notices = useHomeResource(owner, active, 'home-match-alerts', 60000,
    async () => (await fetchNotificationSnapshot()).items.filter(item => item.type === 'schedule_changed'), unified && signedIn);
  const fixturesOwn = useHomeResource(owner, active, `home-fixtures:${completionPlayerId ?? ''}`, 15000,
    () => fetchHomeFixtures(completionPlayerId), unified && signedIn);
  const clubs = useHomeResource(owner, active, 'home-club-entries', 120000,
    async () => userId ? fetchHomeClubEntries(await fetchClubFavourites(userId)) : [], unified && signedIn);
  const local = source === '4m';
  const promotionCutoff = useSyncExternalStore(subscribeToEventPromotionCutoff, eventPromotionCutoff);
  const spotlight = useHomeResource(owner, active, `spotlight:${promotionCutoff}`, 90000, () => fetchFeatured(true), local || unified);
  const happening = useHomeResource(owner, active, 'happening', 60000, () => fetchHappeningNow(true), local);
  const results = useHomeResource(owner, active, 'results:all-divisions', 180000, () => fetchRecentResults(true), local || unified);
  const media = useHomeResource(owner, active, 'media', 300000, () => fetchMediaAlbums(undefined, 6), local || unified);
  const news = useHomeResource(owner, active, 'premier-news', 900000, () => fetchPremierNews().then(page => page.articles), !local);
  const tour = useHomeResource(owner, active, 'tour', 120000, () => fetchProSnapshot('tour'), !local || unified);
  const fixtures = useHomeResource(owner, active, 'fixtures', 60000, () => fetchProSnapshot('fixtures'), !local);
  const live = useHomeResource(owner, active, 'live', 60000, fetchLiveTournaments, !local);
  const fip = useHomeResource(owner, active, 'fip', 3600000, () => fetchProSnapshot('fip-calendar'), !local);
  const presented = [...(live.data || []), ...homeTourEvents([...(fixtures.data?.tournament ? [fixtures.data.tournament] : []), ...(tour.data?.tournaments || [])])];
  const presentationIds = [...new Set(presented.filter(event => event.id > 0).map(event => event.id))].slice(0, 3);
  const tourPresentation = useHomeResource(owner, active, `tour-presentation:${presentationIds.join(',')}`, 900000, () => fetchHomeTourPresentation(presented), !local && signedIn && presentationIds.length > 0);
  useEffect(() => {
    if (!active || !owner) return;
    const timer = setInterval(() => {
      if (!local) void live.refresh(true);
      else if (!unified) void spotlight.refresh(true);
      if (unified) {
        void following.refresh(true);
        void notices.refresh(true);
        void tournamentUpdates.refresh();
        void fixturesOwn.refresh(true);
        void clubs.refresh();
        void tour.refresh();
        void spotlight.refresh();
      }
    }, !unified && local ? 90000 : 60000);
    return () => clearInterval(timer);
  }, [active, local, unified, owner?.key, live.refresh, following.refresh, tournamentUpdates.refresh, notices.refresh, fixturesOwn.refresh, clubs.refresh, tour.refresh, spotlight.refresh]);
  const refresh = async () => {
    await Promise.allSettled([profile, career, clubArea, completion, schedule, payments, following,
      ...(unified ? [notices, fixturesOwn, clubs, tournamentUpdates, spotlight, happening, results, media, tour, fixtures, live, fip, news]
        : local ? [spotlight, happening, results, media] : [tour, fixtures, live, fip, news])].map(resource => resource.refresh(true)));
  };
  return { completion, owner, active, screenActive, signedIn, profile, clubArea, schedule, payments, following, notices, fixturesOwn, clubs, tournamentUpdates, spotlight, happening, results, media, news, tour, fixtures, live, fip, tourPresentation, refresh };
}
