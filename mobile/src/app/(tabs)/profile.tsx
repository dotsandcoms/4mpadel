import { CoachProfileTab } from '@/components/coach-profile-tab';
import { useCoachProfile } from '@/components/coach-profile-provider';
import { PlayerLicenseCard } from '@/components/player-license-card';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MenuButton } from '@/components/app-drawer';
import { EmptyBlock } from '@/components/home-event-card';
import { NotificationBell } from '@/components/home-header';
import { ObserveReady } from '@/components/observe-ready';
import {
  PROFILE_SECTIONS,
  ProfileSectionPager,
  SectionSwitcher,
  type AgendaFilter,
  type EventScope,
  type ProfileSection,
} from '@/components/profile-agenda';
import { ProfileHero, ProfileStatsCard } from '@/components/profile-hero';
import { PressableScale } from '@/components/pressable-scale';
import { Toast, type ToastKind } from '@/components/toast';
import { useTabScenePadding } from '@/hooks/use-tab-scene-padding';
import {
  eventPath,
  fetchSchedule,
  fetchPendingPayments,
  withEntryBalances,
  type CalendarEvent,
} from '@/lib/home';
import { hapticLight, hapticMedium } from '@/lib/haptics';
import {
  fetchProfileMatches,
  fetchProfileTransactions,
  galleryOf,
  rankingsOf,
  updateGallery,
  type RankingRow,
} from '@/lib/profile';
import { openSitePath } from '@/lib/site';
import { addGalleryPhoto, MAX_PLAYER_GALLERY_PHOTOS } from '@/lib/profile-photos';
import { supabase } from '@/lib/supabase';
import { loadingBlue, lightBrand as brand } from '@/theme/tokens';

import { ownHistory } from '@/lib/profile-matches';
import { useHomeOwner, useHomeResource, usePlayerOverview, type Owner } from '@/hooks/use-home-feed';
import { useScreenActive } from '@/hooks/use-screen-active';
import { fetchHomeFixtures } from '@/lib/home-fixtures';
import { companionDrawMatch } from '@/lib/home-draw-fixtures';
import { homeFeedCache } from '@/lib/home-feed-cache';

/** Profile tab. Edit lives on `/edit-profile`, pushed as a native stack page. */
export default function ProfileScreen() {
  const { coach, viewingCoach } = useCoachProfile();
  const owner = useHomeOwner();
  if (coach && viewingCoach) return <CoachProfileTab coach={coach} />;
  return <PlayerProfileScreen key={owner?.key} owner={owner} />;
}

function PlayerProfileScreen({ owner }: { owner?: Owner }) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const tabPad = useTabScenePadding();
  const { width } = useWindowDimensions();
  const pagerRef = useRef<ScrollView>(null);
  const [pagerH, setPagerH] = useState(0);
  const active = useScreenActive();
  const { email, signedIn, profile, career } = usePlayerOverview(owner, active);
  const player = profile.data ?? null;
  const loading = !owner || profile.loading;
  const schedule = useHomeResource(owner, active, 'schedule', 60000, () => fetchSchedule(email, true), signedIn);
  const payments = useHomeResource(owner, active, 'payments', 60000, () => fetchPendingPayments(email, true), signedIn);
  const fixtures = useHomeResource(owner, active, `home-fixtures:${player?.id}`, 15000,
    () => fetchHomeFixtures(player?.id), !!player);
  const history = useHomeResource(owner, active, `profile:matches:4m:${player?.id}:${player?.rankedin_id}`, 60000,
    () => player ? ownHistory(player.id, fetchProfileMatches(player)) : Promise.resolve([]), !!player);
  const tx = useHomeResource(owner, active, `profile:transactions:${player?.id}`, 0,
    () => fetchProfileTransactions(email, player?.id), !!player);
  const fip = useHomeResource(owner, active, `profile:fip:${player?.id}`, 60000, async () => {
    const { data, error } = await supabase.from('player_fip_links').select('local_player_id')
      .eq('local_player_id', player!.id).eq('status', 'verified').limit(1).maybeSingle();
    if (error) throw error;
    return !!data;
  }, !!player);
  const [refreshing, setRefreshing] = useState(false);
  const [section, setSection] = useState<ProfileSection>('events');
  const [eventView, setEventView] = useState<AgendaFilter>('upcoming');
  const [matchView, setMatchView] = useState<AgendaFilter>('upcoming');
  const [eventScope, setEventScope] = useState<EventScope>('all');
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [galleryBusy, setGalleryBusy] = useState(false);
  const galleryMutation = useRef(false);
  const [selectedRanking, setSelectedRanking] = useState<RankingRow | null>(null);
  const [toast, setToast] = useState<{ id: number; message: string; kind: ToastKind } | null>(null);
  const toastSeq = useRef(0);
  const [followerRefreshKey, setFollowerRefreshKey] = useState(0);

  const dismissToast = useCallback(() => setToast(null), []);
  function flash(message: string, kind: ToastKind = 'error') {
    toastSeq.current += 1;
    setToast({ id: toastSeq.current, message, kind });
  }

  async function refresh() {
    setRefreshing(true);
    setFollowerRefreshKey(value => value + 1);
    try {
      await Promise.all([profile, career, schedule, payments, fixtures, history, tx, fip].map(resource => resource.refresh(true)));
    } finally {
      setRefreshing(false);
    }
  }

  const rankings = rankingsOf(player);
  const selected = rankings.find(row => selectedRanking && row.org === selectedRanking.org &&
    row.age_group === selectedRanking.age_group && row.match_type === selectedRanking.match_type) ?? rankings[0] ?? null;
  const gallery = galleryOf(player);
  const transactions = tx.data ?? [];
  const { upcomingEvents, pastEvents } = useMemo(() => {
    const withBalance = withEntryBalances(payments.data ?? []);
    return {
      upcomingEvents: schedule.data?.upcoming.map(withBalance) ?? [],
      pastEvents: schedule.data?.past.map(withBalance) ?? [],
    };
  }, [schedule.data, payments.data]);
  const upcomingMatches = (fixtures.data ?? []).map(fixture => fixture.draw ? companionDrawMatch(fixture.draw) : {
    MatchId: fixture.id,
    Info: { EventName: fixture.eventName, Date: fixture.startsAt, Court: fixture.court,
      Challenger: { Name: fixture.teamOne.join(' & ') }, Challenged: { Name: fixture.teamTwo.join(' & ') } },
  });
  const pastMatches = history.data ?? [];
  const archivedCount = pastMatches.filter(match => !match.Info?.NativeResultId).length;
  const pendingEventIds = useMemo(() => {
    const ids = new Set<number>();
    for (const event of upcomingEvents) {
      if (payments.data?.some((row) => row.eventId === event.id || row.path.split(/[/?#]/).includes(String(event.slug || event.id)))) {
        ids.add(event.id);
      }
    }
    return ids;
  }, [payments.data, upcomingEvents]);
  const sectionCounts = {
    events: upcomingEvents.length + pastEvents.length,
    matches: upcomingMatches.length + pastMatches.length,
    rankings: rankings.length,
    payments: transactions.length,
    photos: gallery.length,
  };

  function goSection(next: ProfileSection, source: 'tap' | 'swipe' = 'tap') {
    if (next === section) return;
    if (source === 'tap') hapticMedium();
    else hapticLight();
    setSection(next);
    if (source === 'tap') {
      const index = PROFILE_SECTIONS.findIndex((item) => item.id === next);
      pagerRef.current?.scrollTo({ x: Math.max(0, index) * width, animated: true });
    }
  }

  async function openEvent(event: CalendarEvent, action?: 'register' | 'pay' | 'manage') {
    const path = eventPath(event);
    await openSitePath(path);
    void action;
  }

  async function showSavedGallery(images: string[]) {
    if (!owner || !player) return;
    homeFeedCache.replace(owner.key, 'profile:sapa-main-v2', { ...player, additional_images: images });
    await profile.refresh();
  }

  async function removeGalleryImage(index: number) {
    if (!player || galleryMutation.current) return;
    galleryMutation.current = true;
    setGalleryBusy(true);
    const next = gallery.filter((_, i) => i !== index);
    try {
      await updateGallery(player.id, next);
      await showSavedGallery(next);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Unable to remove photo.');
    } finally {
      galleryMutation.current = false;
      setGalleryBusy(false);
    }
  }

  async function addGalleryImage() {
    if (!player || galleryMutation.current || gallery.length >= MAX_PLAYER_GALLERY_PHOTOS) return;
    galleryMutation.current = true;
    setGalleryBusy(true);
    try {
      const next = await addGalleryPhoto(player.id);
      if (!next) return;
      await showSavedGallery(next);
      flash('Photo added to your gallery.', 'success');
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Unable to add photo. Please try again.');
    } finally {
      galleryMutation.current = false;
      setGalleryBusy(false);
    }
  }

  return (
    <View className="flex-1 bg-court-page">
      <ObserveReady ready={!loading} />
      <View className="bg-court-page" style={{ paddingTop: insets.top }}>
        <View className="h-[52px] flex-row items-center justify-between px-4">
          <Text accessibilityRole="header" className="text-[20px] font-extrabold text-court-ink">
            Profile
          </Text>
          <View className="flex-row items-center">
            <NotificationBell onPress={() => router.push('/notifications')} />
            <Pressable accessibilityRole="button" accessibilityLabel="Account & settings" onPress={() => router.push('/settings')} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><SymbolView name={{ ios: 'gearshape', android: 'settings', web: 'settings' }} size={22} tintColor="#2449D8" /></Pressable>
            <MenuButton />
          </View>
        </View>
      </View>

      {loading && !player ? (
        <View className="px-5 pt-2">
          <View accessibilityLabel="Loading profile" className="rounded-3xl border border-court-edge bg-court-page/70 p-5">
            <View className="flex-row items-center">
              <View className="h-[88px] w-[88px] rounded-full bg-court-elevated" />
              <View className="ml-4 flex-1">
                <View className="h-3 w-24 rounded bg-court-elevated" />
                <View className="mt-2.5 h-6 w-40 rounded bg-court-elevated" />
              </View>
            </View>
          </View>
        </View>
      ) : null}

      {!loading && !player ? (
        <View className="px-5 pt-2">
          <EmptyBlock
            title={profile.error ? 'Profile unavailable' : 'No Profile Found'}
            body={profile.error ? 'Please try again in a moment.' : "We couldn't link your account to a player profile."}
          />
        </View>
      ) : null}

      {player ? (
        <>
          <View className="px-5 pt-2">
            <ProfileHero
              player={player}
              stats={career.data}
              fipLinked={fip.data}
              followerRefreshKey={followerRefreshKey}
              onFollowersPress={() => router.push({ pathname: '/followers', params: { playerId: String(player.id) } })}
            />
            <PlayerLicenseCard />
            <View className="mt-3">
              {career.data ? (
                <ProfileStatsCard stats={career.data} skillRating={player.skill_rating} />
              ) : career.loading ? (
                <View className="h-[48px] justify-center rounded-2xl border border-court-edge bg-court-elevated p-4" accessibilityLabel="Loading match statistics">
                  <View className="h-4 w-32 rounded bg-court-surface" />
                </View>
              ) : (
                <Text className="py-3 text-sm text-court-muted">{career.error
                  ? 'Couldn’t load match statistics. Pull down to retry.' : 'No saved career record available.'}</Text>
              )}
            </View>
          </View>

          <View className="mt-4 pb-3">
            <SectionSwitcher section={section} counts={sectionCounts} onChange={(next) => goSection(next)} />
          </View>

          <View
            className="flex-1"
            onLayout={(event) => setPagerH(event.nativeEvent.layout.height)}>
            {pagerH > 0 ? (
              <ProfileSectionPager
                width={width}
                height={pagerH}
                section={section}
                pagerRef={pagerRef}
                onSwipe={(next) => goSection(next, 'swipe')}
                counts={sectionCounts}
                eventView={eventView}
                matchView={matchView}
                eventScope={eventScope}
                onEventView={setEventView}
                onMatchView={setMatchView}
                onEventScope={setEventScope}
                upcomingEvents={upcomingEvents}
                completedEvents={pastEvents}
                pendingEventIds={pendingEventIds}
                upcomingMatches={upcomingMatches}
                completedMatches={pastMatches}
                historyStatus={history.error ? 'Couldn’t load match results. Pull down to retry.'
                  : history.loading ? 'Loading saved results…'
                  : career.data && archivedCount < career.data.archivedPlayed
                    ? `${archivedCount} of ${career.data.archivedPlayed} historical results saved` : undefined}
                playerId={String(player.id)}
                rankings={rankings}
                selectedRanking={selected}
                onSelectRanking={setSelectedRanking}
                transactions={transactions}
                txLoading={tx.loading}
                refreshing={refreshing}
                onRefresh={refresh}
                onOpenEvent={openEvent}
                bottomPad={tabPad}
                photosContent={
                  <GalleryBlock
                    gallery={gallery}
                    onOpen={setLightbox}
                    onRemove={removeGalleryImage}
                    onAdd={addGalleryImage}
                    busy={galleryBusy}
                  />
                }
              />
            ) : null}
          </View>
        </>
      ) : null}

      {lightbox ? (
        <Pressable
          onPress={() => setLightbox(null)}
          accessibilityRole="button"
          accessibilityLabel="Close photo"
          className="absolute inset-0 items-center justify-center bg-black/80">
          <Image source={{ uri: lightbox }} style={{ width: '90%', height: '70%' }} contentFit="contain" />
        </Pressable>
      ) : null}

      <Toast
        key={toast?.id ?? 'idle'}
        message={toast?.message ?? null}
        kind={toast?.kind}
        onDismiss={dismissToast}
      />
    </View>
  );
}


function GalleryBlock({
  gallery,
  onOpen,
  onRemove,
  onAdd,
  busy,
}: {
  gallery: string[];
  onOpen: (url: string) => void;
  onRemove: (index: number) => void;
  onAdd: () => void;
  busy: boolean;
}) {
  return (
    <View className="mt-4 rounded-3xl border border-court-edge bg-court-elevated p-5">
      <View className="mb-3 flex-row items-center">
        <SymbolView name="photo.on.rectangle" size={18} tintColor={brand.accent} />
        <Text className="ml-2 text-base font-bold text-court-ink">
          Player Gallery
        </Text>
        <View className="ml-2 rounded-full border border-court-edge bg-court-surface px-2 py-0.5">
          <Text className="text-xs font-semibold text-court-muted">{gallery.length} / {MAX_PLAYER_GALLERY_PHOTOS}</Text>
        </View>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={{ gap: 12 }}>
        {gallery.map((url, index) => (
          <View key={`${url}-${index}`} className="relative">
            <Pressable
              onPress={() => onOpen(url)}
              accessibilityRole="imagebutton"
              accessibilityLabel={`Gallery photo ${index + 1}`}>
              <Image
                source={{ uri: url }}
                style={{ width: 72, height: 72, borderRadius: 16 }}
                contentFit="cover"
              />
            </Pressable>
            <Pressable
              onPress={() => onRemove(index)}
              accessibilityRole="button"
              accessibilityLabel={`Remove gallery photo ${index + 1}`}
              disabled={busy}
              accessibilityState={{ disabled: busy }}
              hitSlop={6}
              className="absolute items-center justify-center rounded-full bg-red-500/80"
              style={{ top: 4, right: 4, width: 18, height: 18 }}>
              <SymbolView name="xmark" size={8} tintColor="#fff" />
            </Pressable>
          </View>
        ))}
        {gallery.length < MAX_PLAYER_GALLERY_PHOTOS ? (
          <Pressable
            onPress={onAdd}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Add gallery photo"
            accessibilityHint="Choose a photo from your library"
            accessibilityState={{ busy, disabled: busy }}
            className="h-[72px] w-[72px] items-center justify-center rounded-2xl border border-dashed border-court-edge bg-court-surface">
            {busy ? <ActivityIndicator color={loadingBlue} /> : <SymbolView name="plus" size={18} tintColor={brand.faint} />}
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}
