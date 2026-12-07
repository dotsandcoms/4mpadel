import { PlayerLicenseCard } from '@/components/player-license-card';
import { Image } from 'expo-image';
import { useFocusEffect, useRouter } from 'expo-router';
import { Observe } from 'expo-observe';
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
import { FadeUp } from '@/components/fade-up';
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
import { LicenseCallout, ProfileHero, ProfileStatsCard } from '@/components/profile-hero';
import { PressableScale } from '@/components/pressable-scale';
import { Toast, type ToastKind } from '@/components/toast';
import { useTabScenePadding } from '@/hooks/use-tab-scene-padding';
import {
  calendarParticipationParams,
  eventPath,
  fetchHomeBundle,
  type CalendarEvent,
  type HomeBundle,
  type ScheduleEntryCta,
} from '@/lib/home';
import { hapticLight, hapticMedium } from '@/lib/haptics';
import {
  fetchProfileBundle,
  fetchProfileTransactions,
  galleryOf,
  publishedProfileMatchStats,
  rankingsOf,
  updateGallery,
  type ProfileBundle,
  type ProfileTransaction,
  type RankingRow,
} from '@/lib/profile';
import { openSitePath } from '@/lib/site';
import { addGalleryPhoto, MAX_PLAYER_GALLERY_PHOTOS } from '@/lib/profile-photos';
import { mergePlayerCompletedMatches, type PlayerMatch } from '@/lib/matches';
import { playerCompletedMatchRow, readPlayerCompletedMatches } from '@/lib/player-completed-matches';
import { supabase } from '@/lib/supabase';
import { loadingBlue, lightBrand as brand } from '@/theme/tokens';

const EMPTY_PROFILE: ProfileBundle = {
  player: null,
  stats: { matchCount: 0, played: 0, wins: 0, losses: 0, lastFive: [], winRatio: 0 },
  tempLicense: null,
};
const EMPTY_MATCHES: PlayerMatch[] = [];

/** Profile tab. Edit lives on `/edit-profile`, pushed as a native stack page. */
export default function ProfileScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const tabPad = useTabScenePadding();
  const { width } = useWindowDimensions();
  const pagerRef = useRef<ScrollView>(null);
  const [pagerH, setPagerH] = useState(0);
  const [bundle, setBundle] = useState<ProfileBundle>(EMPTY_PROFILE);
  const [home, setHome] = useState<HomeBundle | null>(null);
  const [nativeResults, setNativeResults] = useState<{ playerId: string; matches: PlayerMatch[] }>();
  const [fipLinked, setFipLinked] = useState(false);
  const [transactions, setTransactions] = useState<ProfileTransaction[]>([]);
  const [txLoading, setTxLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [statsReady, setStatsReady] = useState(false);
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
  const [statsPlayId, setStatsPlayId] = useState(0);
  const [followerRefreshKey, setFollowerRefreshKey] = useState(0);
  const loadId = useRef(0);
  const profileActor = useRef<string | null | undefined>(undefined);
  const statsPlayerId = useRef<number | null>(null);

  const dismissToast = useCallback(() => setToast(null), []);
  function flash(message: string, kind: ToastKind = 'error') {
    toastSeq.current += 1;
    setToast({ id: toastSeq.current, message, kind });
  }

  const load = useCallback(async (soft?: boolean) => {
    const currentLoad = ++loadId.current;
    setFollowerRefreshKey(value => value + 1);
    setHome(previous => previous?.upcomingMatches.length ? { ...previous, upcomingMatches: [] } : previous);
    if (!soft) setLoading(true);
    try {
      const { data } = await supabase.auth.getUser();
      if (currentLoad !== loadId.current) return;
      profileActor.current = data.user?.id ?? null;
      const email = data.user?.email ?? null;
      const next = await fetchProfileBundle(email, player => {
        if (currentLoad !== loadId.current) return;
        if (statsPlayerId.current !== player?.id) setStatsReady(false);
        setBundle(previous => ({
          player,
          stats: previous.player?.id === player?.id ? previous.stats : EMPTY_PROFILE.stats,
          tempLicense: previous.player?.id === player?.id ? previous.tempLicense : null,
          matchHistory: previous.matchHistory?.playerId === String(player?.player_id_text ?? player?.id)
            ? previous.matchHistory : undefined,
        }));
        setLoading(false);
        setFipLinked(false);
        if (email && player) {
          const playerId = player.player_id_text ?? player.id;
          void readPlayerCompletedMatches(supabase, playerId).then(receipt => {
            if (currentLoad === loadId.current) setNativeResults(receipt ? {
              playerId: receipt.playerId, matches: receipt.matches.map(playerCompletedMatchRow),
            } : undefined);
          }).catch(() => { if (currentLoad === loadId.current) setNativeResults(undefined); });
          void fetchHomeBundle(email, { includeWinLoss: false }).then(next => {
            if (currentLoad === loadId.current) setHome(next);
          }).catch(err => console.warn('[profile] Activity could not load', err));
          setTxLoading(true);
          void fetchProfileTransactions(email)
            .then(next => { if (currentLoad === loadId.current) setTransactions(next); })
            .catch(() => { if (currentLoad === loadId.current) setTransactions([]); })
            .finally(() => { if (currentLoad === loadId.current) setTxLoading(false); });
        } else {
          setHome(null);
          setNativeResults(undefined);
          setTransactions([]);
        }
        if (player) {
          void (async () => {
            try {
              const { data: link } = await supabase.from('player_fip_links').select('local_player_id')
                .eq('local_player_id', player.id).eq('status', 'verified').limit(1).maybeSingle();
              if (currentLoad === loadId.current) setFipLinked(!!link);
            } catch { /* The FIP badge is optional. */ }
          })();
        }
      });
      if (currentLoad !== loadId.current) return;
      // Stats can finish after a photo save; retain the current player fields.
      setBundle(current => ({ ...next, player: current.player?.id === next.player?.id ? current.player : next.player }));
      statsPlayerId.current = next.player?.id ?? null;
      setStatsReady(true);
      const ranks = rankingsOf(next.player);
      setSelectedRanking((current) => current ?? ranks[0] ?? null);
    } catch (err) {
      if (currentLoad === loadId.current) {
        Observe.reportError(new Error('Profile data load failed'));
        console.warn('[profile]', err);
      }
    } finally {
      if (currentLoad === loadId.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setStatsPlayId((n) => n + 1);
      const { data } = supabase.auth.onAuthStateChange((_event, session) => {
        const previous = profileActor.current;
        profileActor.current = session?.user.id ?? null;
        if (previous === undefined || previous === profileActor.current) return;
        loadId.current++;
        setHome(null); setNativeResults(undefined); setBundle(EMPTY_PROFILE); setTransactions([]);
        setSelectedRanking(null); setLightbox(null); setStatsReady(false); setLoading(true);
        void Promise.resolve().then(() => { if (active) void load(); });
      });
      void load(true);
      return () => { active = false; loadId.current += 1; data.subscription.unsubscribe(); };
    }, [load])
  );

  const player = bundle.player;
  const rankings = rankingsOf(player);
  const gallery = galleryOf(player);
  const pendingEvents = (home?.pending ?? []).filter((row) => row.kind === 'payment');
  const upcomingEvents = home?.upcomingSchedule ?? [];
  const pastEvents = home?.pastSchedule ?? [];
  const upcomingMatches = home?.upcomingMatches ?? [];
  const playerId = String(player?.player_id_text ?? player?.id ?? '');
  const savedPlayerId = String(home?.player?.player_id_text ?? home?.player?.id ?? '');
  const matchHistory = bundle.matchHistory?.playerId === playerId ? bundle.matchHistory : undefined;
  const history = matchHistory?.past ?? (playerId === savedPlayerId ? home?.pastMatches ?? EMPTY_MATCHES : EMPTY_MATCHES);
  const native = nativeResults?.playerId === playerId ? nativeResults.matches : EMPTY_MATCHES;
  const pastMatches = useMemo(() => mergePlayerCompletedMatches(native, history), [native, history]);
  const archived = matchHistory?.archived === true;
  const publishedStats = native.length > 0 || archived;
  const profileStats = useMemo(() => publishedStats
    ? publishedProfileMatchStats(pastMatches, archived)
    : bundle.stats, [archived, bundle.stats, pastMatches, publishedStats]);
  const profileStatsReady = statsReady || publishedStats;
  const pendingEventIds = useMemo(() => {
    const ids = new Set<number>();
    for (const event of upcomingEvents) {
      if (pendingEvents.some((row) => row.path.includes(String(event.slug || event.id)))) {
        ids.add(event.id);
      }
    }
    return ids;
  }, [pendingEvents, upcomingEvents]);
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


  async function openEvent(event: CalendarEvent, action?: ScheduleEntryCta['action']) {
    const participationParams = calendarParticipationParams(event);
    if (participationParams) { router.push({ pathname: '/events/[id]', params: participationParams }); return; }
    const path = eventPath(event);
    await openSitePath(path);
    void action;
  }

  async function removeGalleryImage(index: number) {
    if (!player || galleryMutation.current) return;
    galleryMutation.current = true;
    setGalleryBusy(true);
    const next = gallery.filter((_, i) => i !== index);
    try {
      await updateGallery(player.id, next);
      setBundle((current) =>
        current.player?.id === player.id
          ? { ...current, player: { ...current.player, additional_images: next } }
          : current
      );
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
      setBundle(current => current.player?.id === player.id
        ? { ...current, player: { ...current.player, additional_images: next } }
        : current);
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
            <NotificationBell
              label={
                (home?.pending.length ?? 0) > 0
                  ? `Notifications, ${home?.pending.length} waiting`
                  : 'Notifications'
              }
              onPress={() => router.push('/notifications')}
              ringing={(home?.pending.length ?? 0) > 0}
            />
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
            title="No Profile Found"
            body="We couldn't link your account to a player profile."
          />
        </View>
      ) : null}

      {player ? (
        <>
          <View className="px-5 pt-2">
            <FadeUp>
              <ProfileHero
                player={player}
                stats={profileStats}
                playId={statsPlayId}
                fipLinked={fipLinked}
                statsReady={profileStatsReady}
                followerRefreshKey={followerRefreshKey}
                onFollowersPress={() => router.push({ pathname: '/followers', params: { playerId: String(player.id) } })}
              />
            </FadeUp>
            <PlayerLicenseCard />
            {profileStatsReady ? (
              <FadeUp className="mt-3">
                <ProfileStatsCard stats={profileStats} skillRating={player.skill_rating} playId={statsPlayId} />
              </FadeUp>
            ) : (
              <View className="mt-3 h-[48px] justify-center rounded-2xl border border-court-edge bg-court-elevated p-4" accessibilityLabel="Loading match statistics">
                <View className="h-4 w-32 rounded bg-court-surface" />
              </View>
            )}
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
                rankings={rankings}
                selectedRanking={selectedRanking}
                onSelectRanking={setSelectedRanking}
                transactions={transactions}
                txLoading={txLoading}
                refreshing={refreshing}
                onRefresh={() => {
                  setRefreshing(true);
                  void load(true);
                }}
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
