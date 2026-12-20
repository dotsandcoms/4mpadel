import { HomeActionBanner, ProfileCompletionBanner, ProfileCompletionPrompt } from '@/components/home-reminders';
import { useHomeBannerDismissal } from '@/hooks/use-home-banner-dismissal';
import { missingProfileFields } from '@/lib/profile-completion';
import { HomeShortcuts } from '@/components/home-shortcuts';
import { type Href, useNavigation, useRouter } from 'expo-router';
import type { NavigationProp } from 'expo-router/react-navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Platform, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ErrorBanner } from '@/components/error-banner';
import { HomeHeader } from '@/components/home-header';
import { HomeUpdateBanner } from '@/components/home-update-banner';
import { HomeAction } from '@/components/home-action';
import { PremierNewsRail } from '@/components/home-premier-news';
import { TourTarget, ContextualTip, useGuidedTour } from '@/components/guided-tour';
import { NativeSegmentedControl } from '@/components/native-segmented-control';
import { SwipeCards } from '@/components/swipe-cards';
import { companionFixture } from '@/lib/home-draw-fixtures';
import { HomeActivityCards, HomeMatchCard } from '@/components/home-activity';
import { FeedSection, HomeIdentity, LocalNowRail, LocalResults, MediaRail, OfficialFipRail, SectionState, SpotlightRail, TourLiveRail, TourResults, TourSpotlight, UpcomingEntries } from '@/components/home-feed';
import { ObserveReady } from '@/components/observe-ready';
import { useForegroundClock } from '@/hooks/use-foreground-clock';
import { useHomeActivity } from '@/hooks/use-home-activity';
import { clubHomeUpdate, followingHomeUpdate, groupHomeUpdates, mergeHomeUpdates, nextHomeFixture, ownMatchUpdate,
  premierHomeUpdate, type HomeFilter, type HomeUpdate } from '@/lib/home-activity';
import { useHomeFeed } from '@/hooks/use-home-feed';
import { useHomeConditions } from '@/hooks/use-home-conditions';
import { useTabScenePadding } from '@/hooks/use-tab-scene-padding';
import { EMPTY_HOME, profileGaps, resolveFeaturedCta, resolveScheduleEntryCta, type CalendarEvent, type PendingAction } from '@/lib/home';
import { homeEventState, homeOfficialFipEvents, homeTourEvents, tourPath } from '@/lib/home-feed';
import { upcomingTourEvents } from '@/lib/home-tour-presentation';
import { selectProMatches, type ProTournament } from '@/lib/pro-padel';
import { makeCompanionSchedule } from '@/lib/companion-schedule';
import { publishCompanionSchedule } from '@/lib/companion';
import { markPushPromptSeen, requestPushPermission, shouldPromptForPush } from '@/lib/notifications';
import { openSitePath } from '@/lib/site';
import { loadingBlue, lightBrand as b } from '@/theme/tokens';

type Section = 'spotlight' | 'now' | 'upcoming' | 'results' | 'tour-results' | 'media' | 'fip' | 'news'
  | 'first-updates' | 'shortcuts' | 'more-updates' | 'recent' | 'tour-events';

const homeFilters = [
  { value: 'for-you', label: 'For You' },
  { value: 'following', label: 'Following' },
  { value: 'premier', label: 'Premier Padel' },
];

export default function HomeScreen() {
  const router = useRouter(), insets = useSafeAreaInsets(), tabPadding = useTabScenePadding();
  const navigation = useNavigation<NavigationProp<{
    '(calendar)': { screen: 'calendar'; params: { circuit: string; timing: string } };
    rankings: { view: string; source: string; query: string; gender: string };
  }>>();
  const [tab, setTab] = useState<HomeFilter>('for-you'), [refreshing, setRefreshing] = useState(false);
  const banner = useHomeBannerDismissal();
  const tour = useGuidedTour();
  const local = tab !== 'premier';
  const source = local ? '4m' : 'international';
  const feed = useHomeFeed(source, true, true);
  const conditions = useHomeConditions(feed.signedIn, feed.profile.data?.region, feed.clubArea.data);
  useForegroundClock(60_000);
  const now = new Date();
  const playerId = feed.profile.data?.id;
  const list = useRef<FlatList<Section>>(null), mounted = useRef(true), feedOffset = useRef(0);
  const pending = useMemo(() => [...(feed.payments.data ?? []), ...profileGaps(feed.profile.data ?? null)], [feed.payments.data, feed.profile.data]);
  const profileMissing = missingProfileFields(feed.profile.data, feed.completion.data);
  const needsBasics = feed.signedIn && feed.profile.data === null && !feed.profile.error;
  const profileChecked = !feed.profile.loading && !feed.completion.loading;
  const showProfilePrompt = feed.screenActive && feed.signedIn && profileChecked
    && !feed.profile.error && !feed.completion.error
    && (needsBasics || profileMissing.length > 0);
  const openProfileCompletion = () => {
    if (needsBasics) router.push({ pathname: '/(auth)/complete-profile', params: { after: 'profile' } });
    else router.push({ pathname: '/edit-profile', params: { complete: '1' } });
  };
  const actionReminders = pending.filter(action => action.kind !== 'profile');
  const registrationState = feed.schedule.data?.registrationByEvent;
  const decorate = (event: CalendarEvent) => homeEventState(event, registrationState, feed.payments.data);
  const spotlight = (feed.spotlight.data ?? []).map(decorate);
  const upcoming = (feed.schedule.data?.upcoming ?? []).map(event => ({ ...decorate(event), fromSchedule: event.fromSchedule }));
  const internationalEvents = homeTourEvents([...(feed.fixtures.data?.tournament ? [feed.fixtures.data.tournament] : []), ...(feed.tour.data?.tournaments ?? [])]);
  const presentTour = (event: ProTournament) => ({ ...event, ...(feed.tourPresentation.data?.[event.id] ? { photoUrl: feed.tourPresentation.data[event.id].photoUrl || event.photoUrl, name: feed.tourPresentation.data[event.id].name } : {}) });
  const liveEvents = (feed.live.data || []).map(presentTour);
  const comingUpEvents = upcomingTourEvents(internationalEvents, liveEvents).map(presentTour);
  const officialEvents = homeOfficialFipEvents(feed.fip.data?.tournaments ?? []);
  const internationalResults = selectProMatches(feed.tour.data?.matches ?? [], null).filter(match => match.status === 'finished' && match.score.length > 0);
  const incoming = useMemo(() => {
    const tournamentById = new Map(feed.tour.data?.tournaments.map(event => [event.id, event]));
    return mergeHomeUpdates(
      [...(feed.tournamentUpdates.data ?? []).map(item => {
        const update = followingHomeUpdate(item);
        return update ? { ...update, reason: 'Tournament you follow' } : null;
      }), ...(feed.following.data?.items ?? []).map(followingHomeUpdate),
        ...(feed.notices.data ?? []).map(ownMatchUpdate)].filter((update): update is HomeUpdate => !!update),
      selectProMatches(feed.tour.data?.matches ?? [], null).slice(0, 28)
        .map(match => premierHomeUpdate(match, tournamentById.get(match.tournamentId))).filter((update): update is HomeUpdate => !!update),
      (feed.clubs.data ?? []).map(clubHomeUpdate),
    );
  }, [feed.following.data, feed.tour.data, feed.notices.data, feed.clubs.data, feed.tournamentUpdates.data]);
  const activity = useHomeActivity(feed.owner ? feed.owner.id || 'guest' : undefined, feed.active,
    !feed.following.loading && !feed.notices.loading && !feed.tour.loading, incoming, tab);
  const groups = groupHomeUpdates(activity.updates, tab, activity.seen, activity.cutoff, activity.asOf);
  const latestChange = activity.updates.find(update => update.kind === 'match-change'
    && now.getTime() - update.at < 86400000 && !activity.read.has(update.version)
    && (feed.notices.error || incoming.some(item => item.id === update.id)));
  const matchCards = (feed.signedIn ? feed.fixturesOwn.data ?? [] : []).flatMap(fixture => {
    const card = nextHomeFixture([fixture], now.getTime());
    return card ? [card] : [];
  });
  const nextMatch = matchCards[0];
  const quiet = activity.ready && groups.fresh.length === 0;
  const sections: Section[] = ['first-updates', 'shortcuts', 'spotlight', ...(quiet ? ['results' as const] : []),
    'more-updates', ...(!quiet ? ['results' as const] : []), 'recent', 'now',
    'upcoming', ...(local ? [] : ['tour-results' as const, 'tour-events' as const, 'news' as const, 'fip' as const]), 'media'];

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!feed.active || !feed.signedIn || !profileChecked || showProfilePrompt
        || tour?.allowSystemPrompts === false || !(await shouldPromptForPush()) || cancelled) return;
      await requestPushPermission();
      if (!cancelled) await markPushPromptSeen();
    })();
    return () => { cancelled = true; };
  }, [feed.active, feed.signedIn, profileChecked, showProfilePrompt, tour?.allowSystemPrompts]);
  // Reuse the current account's fixtures and tour. Never publish a disabled feed as empty.
  useEffect(() => {
    if (!feed.active || !feed.owner?.id || !feed.schedule.data || !feed.payments.data || feed.schedule.error || feed.payments.error
      || !feed.fixturesOwn.data || feed.fixturesOwn.loading || feed.fixturesOwn.error || feed.profile.loading || feed.profile.error) return;
    void publishCompanionSchedule(feed.owner.id, makeCompanionSchedule({ ...EMPTY_HOME,
      player: feed.profile.data ?? null, upcomingSchedule: upcoming, pending,
      upcomingMatches: feed.fixturesOwn.data.map(companionFixture),
    }), feed.fixturesOwn.data, feed.profile.data ?? null, feed.tour.data).catch(() => {});
  }, [feed.active, feed.owner?.id, feed.schedule.data, feed.payments.data, feed.profile.data, feed.profile.loading,
    feed.profile.error, feed.fixturesOwn.data, feed.fixturesOwn.loading, feed.fixturesOwn.error, feed.tour.data]);

  const open = (path: string) => {
    const [pathname, search = ''] = path.split('?');
    const params = new URLSearchParams(search);
    if (pathname === '/calendar') {
      navigation.navigate('(calendar)', { screen: 'calendar', params: { circuit: params.get('circuit') || 'sa', timing: params.get('timing') || 'upcoming' } });
    } else if (pathname === '/rankings') {
      navigation.navigate('rankings', { view: params.get('view') || 'Discover', source: params.get('source') || 'all', query: '', gender: 'all' });
    } else router.push(path as Href);
  };
  const openEvent = (event: CalendarEvent, targetTab?: 'Matches' | 'Results') => router.push({ pathname: '/events/[id]', params: { id: event.slug || String(event.id), ...(targetTab ? { tab: targetTab } : {}) } });
  const openAction = (event: CalendarEvent, schedule = false) => {
    const cta = schedule ? resolveScheduleEntryCta(event) : resolveFeaturedCta(event, now.getTime());
    if (cta.action === 'view') { openEvent(event); return; }
    if (cta.action === 'matches' || cta.action === 'results') {
      openEvent(event, cta.action === 'matches' ? 'Matches' : 'Results');
      return;
    }
    const balance = feed.payments.data?.find(action => action.eventId === event.id && (action.balanceDue ?? 0) > 0);
    if (event.hasEntryBalance && balance) { void openSitePath(balance.path); return; }
    if (event.is_manual && (cta.action === 'register' || cta.action === 'pay')) {
      router.push({ pathname: '/events/register', params: { id: String(event.id), ...(cta.action === 'pay' ? { mode: 'pay' } : {}) } });
    } else openEvent(event);
  };
  const openUpdate = (item: HomeUpdate) => {
    activity.markRead(item.version);
    if (item.result) router.push({ pathname: '/match-result', params: { match: item.result, context: 'following' } });
    else open(item.path);
  };
  const openPending = (action: PendingAction) => action.kind === 'profile' ? router.push('/edit-profile') : void openSitePath(action.path);
  const openTour = (event: ProTournament) => open(tourPath(event));
  const openPremierNews = (slug?: string) => router.push({ pathname: '/pro/news', params: slug ? { slug } : {} });
  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try { await feed.refresh(); } finally { if (mounted.current) setRefreshing(false); }
  };
  const errors = [feed.profile, feed.completion, feed.schedule, feed.payments, feed.following, feed.clubs, feed.tournamentUpdates, feed.tour, feed.notices, feed.fixturesOwn, ...(local ? [feed.spotlight, feed.happening, feed.results, feed.media] : [feed.tour, feed.fixtures, feed.live, feed.fip])].some(resource => resource.error);
  const clubHighlights = tab === 'for-you' && quiet
    ? groups.recent.filter(card => card.updates[0].reason === 'Club you follow').slice(0, 1) : [];
  const premierHighlights = tab !== 'following' && quiet
    ? groups.recent.filter(card => card.updates[0].premier && card.updates[0].kind === 'result').slice(0, 2 - clubHighlights.length) : [];
  const highlights = [...clubHighlights, ...premierHighlights];
  const recent = groups.recent.filter(card => !highlights.some(shown => shown.key === card.key));
  const showRecent = recent.length > 0 || tab === 'following';
  const state = (resource: { loading: boolean; error: boolean; refresh: (force?: boolean) => Promise<void> }, empty: string) => <SectionState loading={resource.loading} error={resource.error} empty={empty} onRetry={() => void resource.refresh(true)} />;

  function renderSection(section: Section) {
    switch (section) {
      case 'first-updates':
        if (!activity.ready) return <FeedSection title="Updates">{state({ ...feed.tour, loading: true }, '')}</FeedSection>;
        if (groups.fresh.length) return <FeedSection title={activity.returning ? "New since your last visit" : "Recent updates"}>
          <HomeActivityCards cards={groups.fresh.slice(0, 3)} now={now.getTime()} onOpen={openUpdate} />
        </FeedSection>;
        if (tab === 'following') return <FeedSection title="Following">
          <Text style={s.quiet}>{feed.signedIn ? 'You’re caught up.' : 'Sign in to follow players and tournaments.'}</Text>
        </FeedSection>;
        if (!highlights.length) return null;
        return <FeedSection title={clubHighlights.length ? 'Recent highlights' : 'Premier Padel highlights'}
          onMore={clubHighlights.length ? undefined : () => open('/calendar?circuit=pro&timing=past')}>
          <HomeActivityCards cards={highlights} now={now.getTime()} onOpen={openUpdate} />
        </FeedSection>;
      case 'more-updates':
        if (groups.fresh.length <= 3) return null;
        return <View style={{ marginBottom: 20 }}><HomeActivityCards cards={groups.fresh.slice(3)} now={now.getTime()} onOpen={openUpdate} /></View>;
      case 'recent':
        if (!showRecent) return null;
        return <FeedSection title="Recent & seen" onMore={feed.signedIn && tab !== 'premier' ? () => open('/following') : undefined}>
          {recent.length ? <HomeActivityCards cards={recent.slice(0, 6)} now={now.getTime()} onOpen={openUpdate} />
            : <Text style={s.quiet}>Follow players, tournaments or clubs to see their updates here.</Text>}
        </FeedSection>;
      case 'shortcuts':
        return <View style={s.shortcuts}><HomeShortcuts source="4m" onOpen={open} /></View>;
      case 'spotlight':
        return <FeedSection title="Spotlight" onMore={() => open('/calendar')}>
          {spotlight.length ? <SpotlightRail events={spotlight} now={now.getTime()} active={feed.screenActive} onOpen={openEvent} onAction={event => openAction(event)} />
            : state(feed.spotlight, 'New Spotlight events will appear here.')}
        </FeedSection>;
      case 'tour-events':
        if (!comingUpEvents.length) return null;
        return <FeedSection title="Coming up" onMore={() => open('/calendar?circuit=pro')}>
          <TourSpotlight events={comingUpEvents} onOpen={openTour} />
        </FeedSection>;
      case 'now':
        if (local && feed.happening.data?.length === 0 && !feed.happening.loading && !feed.happening.error) return null;
        if (!local && feed.live.data?.length === 0 && !feed.live.loading && !feed.live.error) return null;
        return local ? <FeedSection title="On now" onMore={() => open('/calendar')}>
          {feed.happening.data?.length ? <LocalNowRail events={feed.happening.data} onOpen={openEvent} /> : state(feed.happening, 'No 4M events are on court right now.')}
        </FeedSection> : <FeedSection title="Live now" onMore={() => open('/pro/live')}>
          {liveEvents.length ? <TourLiveRail events={liveEvents} matches={[...(feed.fixtures.data?.matches || []), ...(feed.tour.data?.matches || [])]} onOpen={event => router.push({ pathname: '/pro/tournament/[id]', params: { id: String(event.id), tab: 'matches' } })} /> : state(feed.live, 'No live tournaments at the latest update.')}
        </FeedSection>;
      case 'news':
        return <FeedSection title="Premier Padel news" onMore={() => openPremierNews()}>
          {feed.news.data?.length ? <PremierNewsRail articles={feed.news.data} onOpen={openPremierNews} /> : state(feed.news, 'Headlines will appear when available.')}
        </FeedSection>;
      case 'upcoming':
        if (!feed.signedIn) return null;
        return <FeedSection title="My next events" onMore={() => open('/my-entries')}>
          {upcoming.length ? <UpcomingEntries events={upcoming} onOpen={openEvent} onAction={event => openAction(event, true)} /> : state(feed.schedule, 'Your upcoming entries and saved events will appear here.')}
        </FeedSection>;
      case 'results':
        return <FeedSection title="Latest results" onMore={() => open('/calendar')}>
          {feed.results.data?.length ? <LocalResults events={feed.results.data} onOpen={event => openEvent(event, 'Results')} onWinners={event => router.push({ pathname: '/event-winners', params: { id: String(event.id) } })} /> : state(feed.results, 'Results will appear after events finish.')}
        </FeedSection>;
      case 'tour-results':
        return <FeedSection title="Premier Padel results" onMore={() => open('/calendar?circuit=pro&timing=past')}>
          {internationalResults.length ? <TourResults matches={internationalResults} onOpen={match => open(`/pro/match/${match.id}`)} /> : state(feed.tour, 'Published tour results will appear here.')}
        </FeedSection>;
      case 'media':
        return <FeedSection title="Around the Court" onMore={() => open('/media')}>
          {feed.media.data?.some(album => !!album.cover_image_url) ? <MediaRail albums={feed.media.data} onOpen={album => open(`/media/${album.id}`)} /> : state(feed.media, 'Event photos and highlights will appear here.')}
        </FeedSection>;
      case 'fip':
        return <FeedSection title="FIP Promises & Bronze">
          {officialEvents.length ? <OfficialFipRail events={officialEvents} updatedAt={feed.fip.data?.updatedAt} onOpen={openTour} /> : state(feed.fip, 'New FIP Promises and Bronze events will appear here.')}
        </FeedSection>;
    }
  }

  const sameMatch = nextMatch && latestChange
    && new URLSearchParams(nextMatch.path.split('?')[1]).get('match') === new URLSearchParams(latestChange.path.split('?')[1]).get('match');
  const matchPin = latestChange ? <HomeMatchCard changed label={latestChange.title}
    title={sameMatch ? nextMatch.title : latestChange.reason} detail={latestChange.detail} onOpen={() => openUpdate(latestChange)} />
    : matchCards.length ? <SwipeCards items={matchCards} itemKey={card => card.path} renderCard={(card, index) =>
      <HomeMatchCard label={index ? 'Upcoming match' : 'Your next match'} title={card.title} detail={card.detail}
        players={card.players} onOpen={() => open(card.path)} />} /> : null;
  const revealFeed = (animated: boolean) => list.current?.scrollToOffset({ offset: feedOffset.current, animated });
  const listHeader = <View style={{ flexShrink: 0 }}>
    {latestChange && matchPin}
    <ContextualTip chapter="home" style={{ marginBottom: 12 }} />
    {banner.ready && !banner.hidden && <HomeActionBanner actions={actionReminders} onReview={() => actionReminders.length > 1
      ? open('/notifications') : openPending(actionReminders[0])} onDismiss={banner.dismiss} />}
    <HomeIdentity player={feed.profile.data} loading={feed.profile.loading} {...conditions} now={now}
      onProfile={() => open('/(tabs)/profile')} onRankings={() => open('/rankings?view=Rankings&source=4m')} />
    {feed.signedIn && <ProfileCompletionBanner
      missing={needsBasics ? ['First name', 'Surname', 'Date of birth', 'Mobile number'] : profileMissing}
      onEdit={openProfileCompletion}
    />}
    <View style={{ marginBottom: 16 }}>
      <HomeAction label="Quick Americano" kind="outline" fullWidth icon="people" onPress={() => open('/americano')} />
    </View>
    {!latestChange && matchPin}
    <View onLayout={event => { feedOffset.current = event.nativeEvent.layout.y; }}>
      <TourTarget id="home.feed" onReveal={() => revealFeed(false)} style={{ marginBottom: 14 }}>
        <NativeSegmentedControl label="Home feed" variant="tabs" value={tab} options={homeFilters} onChange={next => {
          if (next === 'for-you' || next === 'following' || next === 'premier') { activity.applyRead(); setTab(next); }
        }} />
      </TourTarget>
    </View>
  </View>;

  return <View style={s.page}>
    <HomeUpdateBanner visible={!showProfilePrompt} top={insets.top + 8} />
    {showProfilePrompt && <ProfileCompletionPrompt onEdit={openProfileCompletion} />}
    <ObserveReady ready={activity.ready || !feed.spotlight.loading} />
    <View style={{ paddingTop: insets.top }}><HomeHeader transparent onSearch={() => open(local ? '/search' : '/search?source=international')} onNotifications={() => open('/notifications')} followers={playerId != null ? { playerId: String(playerId), onPress: () => router.push({ pathname: '/followers', params: { playerId: String(playerId) } }) } : undefined} /></View>
    <FlatList ref={list} data={sections} extraData={feed} keyExtractor={section => section} renderItem={({ item }) => renderSection(item)}
      initialNumToRender={4} maxToRenderPerBatch={3} windowSize={5} showsVerticalScrollIndicator={false}
      contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: Platform.OS === 'ios' ? 32 : tabPadding }}
      refreshControl={<RefreshControl colors={[loadingBlue]} refreshing={refreshing} onRefresh={() => void refresh()} tintColor={loadingBlue} />}
      ListHeaderComponent={listHeader} />
    {activity.pendingCount > 0 && <Pressable accessibilityRole="button" accessibilityLiveRegion="polite"
      style={[s.newUpdates, { top: insets.top + 58 }]} onPress={() => { activity.applyUpdates(); revealFeed(true); }}>
      <Text style={s.newUpdatesText}>{activity.pendingCount} new {activity.pendingCount === 1 ? 'update' : 'updates'}</Text>
    </Pressable>}
    <ErrorBanner message={errors ? 'Some Home updates couldn’t load. Pull to refresh or retry a section.' : null} top={insets.top + 56} bottom={tabPadding} />
  </View>;
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: b.page },
  shortcuts: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: b.elevated, borderRadius: 16, paddingHorizontal: 4, marginBottom: 20 },
  quiet: { color: b.muted, fontSize: 13, lineHeight: 18 },
  newUpdates: { position: 'absolute', alignSelf: 'center', backgroundColor: b.premium, zIndex: 4,
    borderRadius: 24, paddingHorizontal: 16, paddingVertical: 10, minHeight: 44, justifyContent: 'center' },
  newUpdatesText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
});
