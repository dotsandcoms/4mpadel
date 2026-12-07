import { onAccent } from '@/theme/tokens';
import { loadingBlue } from '@/theme/tokens';
import { EventMessagesButton } from '@/components/messaging/entry-buttons';
import { trackEvent } from '@/lib/analytics';
import { requestPushPermission } from '@/lib/notifications';
import { EventNotificationBell } from '@/components/events/follow-tournament';
import { TournamentDraw } from '@/components/events/tournament-draw';
import { ClubLeagueRoundView } from '@/components/events/club-league-round';
import { NativeTeamLeague } from '@/components/events/native-team-league';
import { TeamLeagueRegistration } from '@/components/events/team-league-registration';
import { ClubLeagueRegistration } from '@/components/events/club-league-registration';
import { ClubLeagueFeeCard } from '@/components/events/club-league-fee-card';
import { addToCalendar } from '@/lib/device-calendar';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Modal, Platform, Pressable, RefreshControl, ScrollView, Share, View, type TextStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTabScenePadding } from '@/hooks/use-tab-scene-padding';
import { Notice } from '@/components/events/event-ui';
import { Accordion, CircleAction, EventIcon, EventText as Text, Fade, InfoRows, WebsiteHeader, EventAccent, useEventAccent, type EventIconName } from '@/components/events/website-ui';
import { EventTimeline, RegistrationCountdown } from '@/components/events/event-timeline';
import { EventTitle } from '@/components/events/event-title';
import { TourTarget, TourScrollScope, ContextualTip } from '@/components/guided-tour';
import { fetchEntryBalances, currentEmail, fetchEventPlayerRankings, fetchDivisions, fetchDrawStatus, fetchEvent, fetchEventOrganisation, fetchMyEventRegistrations, fetchPublicEntries, fetchScheduledIds, setEventScheduled,
  type Division, type EventDetail, type EventOrganisation, type EventRegistration, type PublicEntry } from '@/lib/events';
import { entryFee, formatMoney, plainText, registrationState } from '@/lib/event-rules';
import { fetchEventFederationBranding, type FederationBranding } from '@/lib/federation-branding';
import { eventLocation, eventWebUrl, formatEventRange } from '@/lib/home';
import { openSitePath } from '@/lib/site';
import { type EventDrawStatus } from '@/lib/event-draws';
import { cancelledNativeClubLeagueEventId, clubLeagueCalendarScope, clubLeagueSelection, isRankedinClubLeague, publicNativeClubLeagueEventId, readPublicCancelledNativeClubLeague, readPublicClubLeagueRound, readPublicNativeClubLeague, type ClubLeagueRound, type NativeClubLeagueSeason } from '@/lib/club-league-publication';
import { eventDetailTabs, fetchPublicNativeTeamLeague, nativeLeagueSection, requestedEventDetailTab, type EventDetailTab } from '@/lib/native-team-league';
import { kitKatCalendarTab, kitKatCompetitionPath, kitKatCompetitionSection, readKitKatCalendarSeason } from '@/lib/kit-kat-league-archive';
import type { LeagueSeason } from '@/lib/native-team-league-standings';
import { readPublicLeagueRegistration, type LeagueSignupCheck } from '@/lib/team-league-registration';
import { isConfirmedClubScorePublished, type ClubScoreConfirmationReceipt } from '@/lib/club-league-score-submissions';
import { supabase } from '@/lib/supabase';
import { buildEventTeams, type RankedPlayer } from '@/lib/event-teams';
import { nativeSapaSeedCategory } from '@/lib/sapa-main-ranking-edition';
import { readPublishedEventSeeds, type PublishedEventSeeds } from '@/lib/sapa-main-draw-seeds';
import { TeamDivisionCard, TopSeedRows } from '@/components/events/event-teams';
import { EventRichText } from '@/components/events/event-rich-text';
import { EventLocation } from '@/components/events/event-location';
import { eventMapLocation, openEventDirections } from '@/lib/event-map';
import { TournamentDetails, PrizeMoney, EventWeatherSection } from '@/components/events/event-content';
import { EventInformation } from '@/components/events/event-information';
import { EventActivity } from '@/components/events/event-activity';
import { EventMedia } from '@/components/events/event-media';
import { RegistrationEntries } from '@/components/events/registration-entries';
import HistoricalTournamentEntries from '@/components/events/historical-tournament-entries';
import { lightSapaTone as sapaTone } from '@/theme/sapa';
import { fetchEventEntrySheet } from '@/lib/event-documents';
import { entrySheetHtml } from '@/lib/event-pdf-html';

export default function EventScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <EventContent key={id} />;
}
const noTournamentDraw: EventDrawStatus = { source: 'none', hasDraw: false, hasResults: false, isFinished: false, isLive: false };

function EventContent() {
  const { id, division, match, tab: initialTab, drawSource, drawChoice, signup, pool, round: roundId } = useLocalSearchParams<{ id: string; division?: string; match?: string; tab?: string; drawSource?: string; drawChoice?: string; signup?: string; pool?: string; round?: string }>();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const rankedinChoice = /^[1-9]\d*(?::[1-9]\d*)?$/;
  const divisionId = division && (uuid.test(division) || drawSource === 'rankedin' && rankedinChoice.test(division)) ? division : undefined;
  const matchId = match && (uuid.test(match) || drawSource === 'rankedin' && /^[1-9]\d*$/.test(match)) ? match : undefined;
  const requestedDrawSource = drawSource === 'rankedin' ? 'rankedin'
    : drawSource === 'native' || (divisionId && uuid.test(divisionId)) || (matchId && uuid.test(matchId)) ? 'native' : undefined;
  const drawChoiceId = drawChoice && (uuid.test(drawChoice) || drawSource === 'rankedin' && rankedinChoice.test(drawChoice)) ? drawChoice : undefined;
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const tabPadding = useTabScenePadding();
  const tourScroll = useRef<ScrollView>(null), tourContent = useRef<View>(null!);
  const signupAnchor = useRef<View>(null);
  const revealedSignup = useRef<string | null>(null);
  const goToSignup = signup === '1' && /^[1-9]\d*$/.test(id);
  const revealSignup = useCallback(() => {
    const anchor = signupAnchor.current, content = tourContent.current;
    if (!goToSignup || revealedSignup.current === id || !anchor || !content) return;
    anchor.measureLayout(content, (_x, y) => {
      if (signupAnchor.current !== anchor) return;
      revealedSignup.current = id;
      tourScroll.current?.scrollTo({ y: Math.max(0, y - 64), animated: false });
    }, () => {});
  }, [goToSignup, id]);
  useEffect(() => {
    if (!goToSignup) revealedSignup.current = null;
    else revealSignup();
  }, [goToSignup, revealSignup]);
  const [event, setEvent] = useState<EventDetail | null>(null);
  const [clubRound, setClubRound] = useState<ClubLeagueRound | null>(null);
  const [nativeClubRead, setNativeClubRead] = useState<NativeClubLeagueSeason | null>(null);
  const [cancelledClubRead, setCancelledClubRead] = useState<NativeClubLeagueSeason | null>(null);
  const nativeClub = nativeClubRead?.eventId === publicNativeClubLeagueEventId(event) ? nativeClubRead : null;
  const cancelledClubEventId = cancelledNativeClubLeagueEventId(event);
  const cancelledClub = cancelledClubRead?.eventId === cancelledClubEventId ? cancelledClubRead : null;
  const clubScope = clubLeagueCalendarScope(event);
  const archivedClubRound = clubRound?.eventId === clubScope?.eventId && clubRound?.providerId === clubScope?.providerId ? clubRound : null;
  const [divisions, setDivisions] = useState<Division[]>([]);
  const [registrations, setRegistrations] = useState<EventRegistration[]>([]);
  const [entries, setEntries] = useState<PublicEntry[]>([]);
  const [profiles, setProfiles] = useState<RankedPlayer[]>([]);
  const [seedSnapshot, setSeedSnapshot] = useState<{ eventId: number; seeds?: PublishedEventSeeds; failed?: boolean } | null>(null);
  const [organisation, setOrganisation] = useState<EventOrganisation | null>(null);
  const [eventFederation, setEventFederation] = useState<{ eventId: EventDetail['id']; branding: FederationBranding | null } | null>(null);
  const [drawStatus, setDrawStatus] = useState<EventDrawStatus>(noTournamentDraw);
  const [leaguePublication, setLeaguePublication] = useState<{
    routeId: string; season: LeagueSeason | null; archive: { eventId: number; teams: number; fixtures: number } | null;
  } | null>(null);
  const [leagueSignup, setLeagueSignup] = useState<LeagueSignupCheck | null>(null);
  const clubRegistration = leagueSignup?.kind === 'club' && leagueSignup.eventId === publicNativeClubLeagueEventId(event);
  const isClubLeague = !!nativeClub || clubRegistration || !!cancelledClub || isRankedinClubLeague(event);
  const [drawError, setDrawError] = useState('');
  const [publicError, setPublicError] = useState('');
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [accountError, setAccountError] = useState('');
  const [manageRequested, setManageRequested] = useState(false);
  const [posterOpen, setPosterOpen] = useState(false);
  const [downloadingPlayers, setDownloadingPlayers] = useState(false);
  const playerDownloadLock = useRef(false);
  const [selectedVenue, setSelectedVenue] = useState('');
  const [tab, setTab] = useState<EventDetailTab>('Overview');
  const archivedLeague = leaguePublication?.routeId === id && leaguePublication.archive?.eventId === event?.id
    ? leaguePublication.archive ?? null : null;
  const hasKitKatArchive = Boolean(archivedLeague);
  useEffect(() => {
    const clubTabs: Record<string, EventDetailTab> = { players: 'Players', teams: 'Players', draws: 'Draws', fixtures: 'Draws', results: 'Results', standings: 'Results' };
    const linkedTab = hasKitKatArchive ? kitKatCalendarTab(initialTab) ?? initialTab
      : isClubLeague && initialTab ? clubTabs[initialTab.toLowerCase()] ?? initialTab : initialTab;
    setTab(goToSignup ? 'Overview' : requestedEventDetailTab(linkedTab, Boolean(matchId || divisionId)));
  }, [id, initialTab, matchId, divisionId, goToSignup, isClubLeague, hasKitKatArchive]);
  const league = leaguePublication?.routeId === id && leaguePublication.season
    && String(leaguePublication.season.eventId) === String(event?.id) ? leaguePublication.season : null;
  const leagueSection = nativeLeagueSection(tab, league);
  const archiveSection = hasKitKatArchive ? kitKatCompetitionSection(tab) : undefined;
  const showClubCompetition = isClubLeague && !league;
  const clubSection = tab === 'Players' || tab === 'Draws' || tab === 'Results';
  const clubCompetition = nativeClub ?? cancelledClub ?? archivedClubRound;
  const clubEntries = clubCompetition
    ? clubLeagueSelection(clubCompetition, { round: roundId, pool, match: matchId }).pools.reduce((count, pool) => count + pool.entries.length, 0)
    : null;
  const [gender, setGender] = useState('Men');
  const request = useRef(0);
  const eventActor = useRef<string | null | undefined>(undefined);
  const [leagueActorId, setLeagueActorId] = useState<string | null>(null);
  const load = useCallback(async () => {
    const current = ++request.current;
    setLoading(true); setError(''); setActionError(''); setAccountError(''); setPublicError(''); setDrawError('');
    try {
      const row = await fetchEvent(id);
      const club = isRankedinClubLeague(row), scope = clubLeagueCalendarScope(row);
      const [divs, publishedLeague, signup, archivedClub, publishedClub, completedClub, archivedKitKat] = await Promise.all([
        row.is_manual && !row.is_weekly && !club ? fetchDivisions(row.id) : Promise.resolve([]),
        fetchPublicNativeTeamLeague(row),
        readPublicLeagueRegistration(row),
        scope ? readPublicClubLeagueRound(supabase, scope) : Promise.resolve(null),
        readPublicNativeClubLeague(supabase, publicNativeClubLeagueEventId(row)),
        readPublicCancelledNativeClubLeague(supabase, cancelledNativeClubLeagueEventId(row)),
        readKitKatCalendarSeason(supabase, row),
      ]);
      if (current !== request.current) return;
      setEvent(row); setDivisions(divs);
      void fetchEventFederationBranding(supabase, row).catch(() => null).then(branding => {
        if (current === request.current) setEventFederation({ eventId: row.id, branding });
      });
      setLeaguePublication({ routeId: id, season: publishedLeague, archive: archivedKitKat ? {
        eventId: row.id, teams: archivedKitKat.teams.length,
        fixtures: archivedKitKat.board.MatchesSectionModel.Rounds.reduce((total, round) => total + round.Matches.length, 0),
      } : null });
      setLeagueSignup(signup);
      setClubRound(archivedClub);
      setNativeClubRead(previous => publishedClub && previous?.eventId === publishedClub.eventId
        && previous.revision > publishedClub.revision ? previous : publishedClub);
      setCancelledClubRead(completedClub);
      const showClub = club || !!publishedClub || !!completedClub || signup.kind === 'club';
      const seedRead = row.is_manual && divs.length && !showClub && !publishedLeague
        ? readPublishedEventSeeds(supabase, row.id, divs.filter(division => nativeSapaSeedCategory(division.seeding_ranking_source)).map(division => division.id))
        : Promise.resolve(undefined);
      const publicResults = await Promise.allSettled([row.is_manual && !showClub ? fetchPublicEntries(row.id) : Promise.resolve([]), fetchEventOrganisation(row.organisation_id),
        publishedLeague || showClub || archivedKitKat ? Promise.resolve(noTournamentDraw) : fetchDrawStatus(row, requestedDrawSource),
        showClub || archivedKitKat ? Promise.resolve([]) : fetchEventPlayerRankings(), seedRead]);
      if (current !== request.current) return;
      if (publicResults[0].status === 'fulfilled') setEntries(publicResults[0].value);
      if (publicResults[1].status === 'fulfilled') setOrganisation(publicResults[1].value);
      if (publicResults[2].status === 'fulfilled') setDrawStatus(publicResults[2].value);
      else setDrawError('Published draws could not load. Pull down to retry.');
      if (publicResults[3].status === 'fulfilled') setProfiles(publicResults[3].value);
      const publication = publicResults[4];
      setSeedSnapshot(publication.status === 'fulfilled' ? { eventId: row.id, seeds: publication.value } : { eventId: row.id, failed: true });
      if (publicResults.slice(0, 4).some(result => result.status === 'rejected')) setPublicError('Some event information could not load. Pull down to retry.');
      try {
        const email = await currentEmail();
        const [ids, regs] = email ? await Promise.all([fetchScheduledIds(email), fetchMyEventRegistrations(row.id, email)]) : [[], []];
        if (current !== request.current) return;
        setSaved(ids.includes(row.id));
        if (regs.length && row.is_manual) {
          try { const balances = await fetchEntryBalances(row.id); if (current === request.current) setRegistrations(regs.map(r => ({ ...r, balance: balances.find(b => b.registrationId === r.id) }))); }
          catch { if (current === request.current) setRegistrations(regs.map(r => ({ ...r, balanceCheckFailed: true }))); }
        } else setRegistrations(regs);
      } catch { if (current === request.current) setAccountError('Could not refresh your schedule and entries. Pull down to retry.'); }
    } catch (e) { if (current === request.current) setError(e instanceof Error ? e.message : 'Could not load this event.'); }
    finally { if (current === request.current) setLoading(false); }
  }, [id, divisionId, matchId, requestedDrawSource]);
  useFocusEffect(useCallback(() => {
    let active = true;
    void load();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void load(); });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      const actor = session?.user.id ?? null, previous = eventActor.current;
      eventActor.current = actor;
      setLeagueActorId(actor);
      if (previous === undefined || previous === actor) return;
      request.current++;
      setRegistrations([]); setSaved(false); setManageRequested(false);
      void Promise.resolve().then(() => { if (active) void load(); });
    });
    return () => { active = false; request.current++; sub.remove(); data.subscription.unsubscribe(); };
  }, [load]));
  const refreshClubScore = useCallback(async (confirmation: ClubScoreConfirmationReceipt, signal: AbortSignal) => {
    const fresh = await readPublicNativeClubLeague(supabase, confirmation.eventId, signal);
    if (signal.aborted || !fresh || !isConfirmedClubScorePublished(fresh, confirmation)) return;
    setNativeClubRead(previous => previous?.eventId === confirmation.eventId && previous.revision < fresh.revision ? fresh : previous);
  }, []);
  useEffect(() => { if (event?.id) void trackEvent('content_view', { content_type: 'events', content_id: `event:${event.id}` }); }, [event?.id]);
  const runAction = async (action: () => Promise<unknown>) => {
    setActionError('');
    try { await action(); } catch (e) { setActionError(e instanceof Error ? e.message : 'Could not complete that action. Please try again.'); }
  };
  const openLeagueArchive = (section: EventDetailTab) => {
    const destination = kitKatCompetitionPath(section);
    if (hasKitKatArchive && destination) void runAction(() => openSitePath(destination, { forceBrowser: true }));
  };
  const toggleSaved = async () => {
    if (!event || saving) return;
    setSaving(true);
    await runAction(async () => { await setEventScheduled(event.id, !saved); setSaved(!saved); if (!saved) void requestPushPermission().catch(() => {}); });
    setSaving(false);
  };
  const back = () => router.canGoBack() ? router.back() : router.replace('/calendar');
  const allowNewRegistration = !isClubLeague && !archivedLeague && leagueSignup?.kind === 'legacy';
  const teamRegistration = !nativeClub && leagueSignup?.kind === 'configured' ? leagueSignup.registration : null;
  const register = (mode?: 'pay') => {
    if (!event) return;
    if (mode !== 'pay' && !allowNewRegistration) return;
    if (mode !== 'pay' && registrationState(event) !== 'open') { setActionError('Registration is not open for this event. An access code cannot override the registration dates.'); return; }
    router.push({ pathname: '/events/register', params: { id: String(event.id), ...(mode ? { mode } : {}) } });
  };
  const directions = () => event && runAction(async () => { await openEventDirections(eventMapLocation(event, selectedVenue).query, Platform.OS, Linking.openURL); void trackEvent('feature_interaction', { feature: 'event_details', action: 'directions_open' }); });
  const downloadPlayers = async () => {
    if (!event || playerDownloadLock.current) return;
    playerDownloadLock.current = true; setDownloadingPlayers(true);
    await runAction(async () => {
      const sheet = await fetchEventEntrySheet(event.id);
      const { exportEventPdf } = await import('@/lib/event-pdf-export');
      await exportEventPdf(entrySheetHtml(sheet), sheet.eventName);
    });
    playerDownloadLock.current = false; setDownloadingPlayers(false);
  };
  const state = event ? registrationState(event) : 'closed';
  const count = event?.is_manual ? event.is_weekly ? entries.filter(r => r.status !== 'withdrawn' && (!r.registered_by_hash || !r.email_hash || r.email_hash === r.registered_by_hash)).length : entries.length : event?.registered_players || 0;
  const fees = event ? divisions.map(d => entryFee(event, d)).filter(f => f > 0) : [];
  const fee = event ? fees.length ? Math.min(...fees) === Math.max(...fees) ? `R${Math.min(...fees)}` : `R${Math.min(...fees)}–R${Math.max(...fees)}` : entryFee(event) > 0 ? `R${entryFee(event)}` : '—' : '—';
  const stats: { label: string; value: string | number; icon: EventIconName }[] = event ? [
    league || teamRegistration || archivedLeague ? { label: 'Teams', value: league?.teams.length ?? teamRegistration?.teams.length ?? archivedLeague?.teams ?? 0, icon: 'person.2' }
      : { label: 'Entries', value: showClubCompetition ? clubEntries ?? '—' : publicError && event.is_manual ? '—' : count, icon: 'person.2' },
    ...(league || archivedLeague ? [{ label: 'Fixtures', value: league?.fixtures.length ?? archivedLeague?.fixtures ?? 0, icon: 'calendar' as const }]
      : teamRegistration || isClubLeague ? [] : event.is_quick_event ? [{ label: 'Time', value: [event.start_time?.slice(0, 5), event.end_time?.slice(0, 5)].filter(Boolean).join('–') || 'TBC', icon: 'clock' as const }, { label: 'Court Type', value: event.indoor_outdoor || event.courts || 'TBC', icon: 'rectangle.split.2x2' as const }] : !event.is_weekly ? [{ label: 'Points', value: event.points || '1000', icon: 'trophy' as const }, { label: 'Divisions', value: divisions.length, icon: 'square.grid.2x2' as const }] : []),
    ...(!teamRegistration ? [{ label: 'Entry Fee', value: fee, icon: 'dollarsign.circle' as const }] : []),
    ...(Number(event.prize_money_total) > 0 ? [{ label: 'Prize Money', value: `R${Number(event.prize_money_total).toLocaleString('en-GB')}`, icon: 'trophy' as const }] : []),
  ] : [];
  const tone = sapaTone(event?.sapa_status);
  const accent = tone.fill;
  const eventSeeds = event?.id === seedSnapshot?.eventId ? seedSnapshot : null;
  const teams = useMemo(() => buildEventTeams(divisions, entries, profiles, eventSeeds?.seeds), [divisions, entries, profiles, eventSeeds]);
  const pendingPayment = registrations.some(r => r.payment_status !== 'paid' && Number(divisions.find(d => d.id === r.division_id)?.entry_fee || 0) > 0);
  const posterUrl = event?.poster_image_url || event?.custom_image_url;
  const hasSapa = !!event?.sapa_status && event.sapa_status !== 'None';
  const federation = eventFederation?.eventId === event?.id ? eventFederation?.branding : null;
  const badgeStyle: TextStyle = { color: tone.text, fontSize: 9, fontWeight: '700', letterSpacing: 1, borderWidth: 1, borderColor: tone.border, borderRadius: 16, paddingHorizontal: 9, paddingVertical: 4 };
  const sponsors = event?.sponsor_logos?.filter(url => url && url !== organisation?.logo_url && url !== event.poster_image_url && url !== event.custom_image_url) || [];
  return <EventAccent value={accent}><View style={{ flex: 1, backgroundColor: '#F5F6F3', paddingTop: insets.top }}>
    <WebsiteHeader />
    {event && <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}><TourTarget id="event.messages"><EventMessagesButton eventId={event.id} /></TourTarget></View>}
    <TourScrollScope scroll={tourScroll} content={tourContent}><ScrollView ref={tourScroll} innerViewRef={tourContent} keyboardShouldPersistTaps="handled" stickyHeaderIndices={event ? [1] : []} refreshControl={<RefreshControl colors={[loadingBlue]} refreshing={loading && !!event} onRefresh={load} tintColor={loadingBlue} />} contentContainerStyle={{ paddingBottom: tabPadding, backgroundColor: '#f9fafb' }}>
      {event ? <View style={{ backgroundColor: '#F5F6F3' }}>
        <View style={{ paddingHorizontal: 20, paddingTop: 16, flexDirection: 'row', justifyContent: 'space-between' }}>
          <CircleAction name="arrow.left" label="Back to calendar" onPress={back} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TourTarget id="event.bell"><EventNotificationBell eventId={event.id} eventName={event.event_name || 'Tournament'} circle /></TourTarget>
            <TourTarget id="event.calendar"><CircleAction name="calendar" label="Add to calendar" onPress={() => void runAction(() => addToCalendar({ title: event.event_name || "Padel event", startDate: event.start_date || "", endDate: event.end_date, location: eventLocation(event), url: eventWebUrl(event) }))} /></TourTarget>
            <TourTarget id="event.share"><CircleAction name="square.and.arrow.up" label="Share event" onPress={() => void runAction(() => Share.share({ message: `${event.event_name}\n${eventWebUrl(event)}`, url: eventWebUrl(event) }).then(result => { if (result.action === Share.sharedAction) void trackEvent('share', { content_type: 'events', method: 'native' }); }))} /></TourTarget>
            <TourTarget id="event.save"><CircleAction name={saved ? 'checkmark' : 'plus'} label={saved ? 'Remove from My Schedule' : 'Add to My Schedule'} onPress={toggleSaved} selected={saved} disabled={saving || !!accountError} /></TourTarget>
          </View>
        </View>
        <View style={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: 40 }}>
          <ContextualTip chapter="event" mode="tip" label="Show me around this event" style={{ marginBottom: 12 }} />
          <TourTarget id="event.summary">
            <View style={{ flexDirection: 'row', alignItems: posterUrl ? 'flex-start' : 'center', gap: 12 }}>
              {!!posterUrl && <Pressable accessibilityRole="button" accessibilityLabel="View event poster" onPress={() => setPosterOpen(true)} style={{ width: '36%', maxWidth: 132, aspectRatio: 0.89, borderRadius: 10, overflow: 'hidden' }}>
                <Image source={{ uri: posterUrl }} contentFit="contain" style={{ width: '100%', height: '100%' }} />
              </Pressable>}
              <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 6 }}>
                  {hasSapa && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
                    <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={[badgeStyle, { flexShrink: 1 }]}>{event.sapa_status?.toUpperCase()}</Text>
                    <Text numberOfLines={1} style={badgeStyle}>SAPA</Text>
                  </View>}
                  <ContextualTip chapter="event" mode="replay" replayLabel="Event guide" style={{ marginStart: 'auto', maxWidth: '100%', alignSelf: 'center' }} />
                </View>
                <View style={{ flexDirection: 'row' }}>
                  <EventTitle key={event.id} title={event.event_name || 'Tournament'} />
                </View>
              </View>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginVertical: 14 }}>
              <EventIcon name="calendar" size={14} /><Text style={{ fontSize: 12, flexShrink: 1, color: '#16251fe6' }}>{event.event_dates || formatEventRange(event.start_date, event.end_date)}</Text>
              <Text style={{ fontSize: 12, marginHorizontal: 4, color: '#16251f55' }}>|</Text><EventIcon name="mappin.and.ellipse" size={14} /><Text numberOfLines={1} style={{ fontSize: 12, flex: 1, color: '#16251fe6' }}>{eventLocation(event)}</Text>
            </View>
          </TourTarget>
          <TourTarget id="event.stats" style={{ flexDirection: 'row', borderRadius: 16, borderColor: '#16251f1a', borderWidth: 1, overflow: 'hidden', backgroundColor: '#fff' }}>
            {stats.map((stat, i) => <View key={stat.label} style={{ flex: 1, paddingVertical: 16, paddingHorizontal: 1, alignItems: 'center', borderLeftWidth: i ? 1 : 0, borderColor: '#16251f1a', gap: 4 }}><EventIcon name={stat.icon} /><Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ fontSize: 14, fontWeight: '700', textAlign: 'center', alignSelf: 'stretch' }}>{stat.value}</Text><Text style={{ fontSize: 9, color: '#16251f80', letterSpacing: 0.3 }}>{stat.label.toUpperCase()}</Text></View>)}
          </TourTarget>
          {(federation || organisation?.logo_url || sponsors.length > 0) && <View style={{ flexDirection: 'row', marginTop: 12, borderRadius: 16, borderColor: '#16251f1a', borderWidth: 1, backgroundColor: '#fff', overflow: 'hidden' }}>
            {federation && (
              <View style={{ width: 92, paddingHorizontal: 8, paddingVertical: 12, alignItems: 'center', borderRightWidth: organisation?.logo_url || sponsors.length ? 1 : 0, borderColor: '#16251f1a', gap: 8 }}>
                <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 9, color: '#386018' }}>{federation.shortName}</Text>
                <Image source={{ uri: federation.logoUrl }} accessibilityLabel={federation.name} contentFit="contain" style={{ width: 48, height: 48 }} />
              </View>
            )}
            {organisation?.logo_url && <Pressable accessibilityRole="button" accessibilityLabel={organisation.name} onPress={() => organisation.slug && void runAction(() => openSitePath(`/organisations/${organisation.slug}`))} style={{ width: 92, paddingHorizontal: 8, paddingVertical: 12, alignItems: 'center', borderRightWidth: sponsors.length ? 1 : 0, borderColor: '#16251f1a', gap: 8 }}><Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 9, color: "#386018" }}>ORGANISATION</Text><Image source={{ uri: organisation.logo_url }} style={{ width: 55, height: 32 }} contentFit="contain" /></Pressable>}
            {sponsors.length > 0 && <View style={{ flex: 1, padding: 12, gap: 8, alignItems: 'center' }}><Text style={{ fontSize: 9, color: "#386018" }}>SPONSORS</Text><ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false} style={{ alignSelf: 'stretch' }} contentContainerStyle={{ alignItems: 'center', justifyContent: sponsors.length <= 3 ? 'space-evenly' : 'flex-start', flexGrow: 1, gap: 8 }}>{sponsors.map(url => <Image key={url} source={{ uri: url }} style={{ width: 40, height: 32 }} contentFit="contain" />)}</ScrollView></View>}
          </View>}
          {(registrations.length > 0 || allowNewRegistration) && <TourTarget id="event.registration"><RegistrationCountdown event={event} onRegister={() => { if (registrations.length) { setTab('Overview'); setManageRequested(true); } else register(); }} label={registrations.length ? 'Manage Entry' : state === 'open' ? 'Register' : null} onDownloadPlayers={league || teamRegistration || isClubLeague || archivedLeague ? undefined : () => void downloadPlayers()} downloadingPlayers={downloadingPlayers} /></TourTarget>}
          {!showClubCompetition && <TourTarget id="event.progress"><EventTimeline event={event} hasDraw={Boolean(league?.fixtures.length || archivedLeague?.fixtures) || drawStatus.hasDraw} /></TourTarget>}
          {!!(actionError || accountError || publicError) && <View style={{ marginTop: 12 }}><Notice title="Please try again" onRetry={load}>{actionError || accountError || publicError}</Notice></View>}
          {state === 'cancelled' && <View style={{ marginTop: 12 }}><Notice title="Event cancelled">This event is no longer taking place.</Notice></View>}
        </View>
      </View> : <View style={{ backgroundColor: '#F5F6F3', padding: 30 }}>{loading ? <ActivityIndicator color={loadingBlue} /> : <Notice title="Event unavailable" onRetry={load}>{error}</Notice>}</View>}
      {event && <TourTarget id="event.tabs"><View style={{ flexDirection: 'row', backgroundColor: '#fff', paddingHorizontal: 16, borderBottomColor: '#e5e7eb', borderBottomWidth: 1 }}>
        {eventDetailTabs.map(label => <Pressable key={label} accessibilityRole="tab" accessibilityState={{ selected: label === tab }} onPress={() => { void trackEvent('feature_interaction', { feature: 'event_details', action: 'tab', selection: label.toLowerCase() }); setTab(label); }} style={{ flex: (league || archivedLeague) && label === 'Results' ? 1.3 : 1, paddingVertical: 16, borderBottomWidth: 2, borderBottomColor: label === tab ? '#0a0a0a' : 'transparent', alignItems: 'center' }}><Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ color: label === tab ? '#0a0a0a' : '#65726B', fontSize: 12, fontWeight: label === tab ? '500' : '400' }}>{nativeLeagueSection(label, league) ?? (hasKitKatArchive ? kitKatCompetitionSection(label) : undefined) ?? (showClubCompetition && label === 'Draws' ? 'Fixtures' : label)}</Text></Pressable>)}
      </View></TourTarget>}
      {event && <View style={{ paddingHorizontal: 16, paddingTop: 24, gap: 24, backgroundColor: '#f9fafb', minHeight: 300 }}>
        {tab === 'Overview' && <>
          {teamRegistration && <View ref={teamRegistration.eventId === id ? signupAnchor : undefined} collapsable={false} onLayout={teamRegistration.eventId === id ? revealSignup : undefined}>
            <TeamLeagueRegistration key={teamRegistration.eventId} registration={teamRegistration} published={Boolean(league)} />
          </View>}
          {clubRegistration && <View ref={signupAnchor} collapsable={false} onLayout={revealSignup}>
            <ClubLeagueRegistration eventId={String(event.id)} refreshKey={request.current} />
          </View>}
          {cancelledClubEventId && leagueActorId && <ClubLeagueFeeCard key={`${cancelledClubEventId}:${leagueActorId}:cancelled`}
            eventId={cancelledClubEventId} actorId={leagueActorId} refreshKey={request.current} cancelledOnly />}
          {cancelledClub && <LightButton label="Completed Club League rounds" onPress={() => setTab('Results')} />}
          {archivedLeague && <LightButton label="View league standings on 4M" role="link" onPress={() => openLeagueArchive('Results')} />}
          {leagueSignup?.kind === 'unavailable' && <Notice title="League registration unavailable" onRetry={load}>Pull down or retry to check registration.</Notice>}
          {allowNewRegistration && event.registration_access === 'code' && state === 'open' && !registrations.length && <View style={{ padding: 16, borderRadius: 16, backgroundColor: '#fff7ed', borderColor: '#fed7aa', borderWidth: 1, gap: 18 }}>
            <View style={{ flexDirection: 'row', gap: 12 }}><View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: '#ffedd5', alignItems: 'center', justifyContent: 'center' }}><EventIcon name="lock" size={20} color="#c2410c" /></View><View style={{ flex: 1, gap: 6 }}><Text style={{ fontSize: 16, fontWeight: '400', color: '#020617' }}>Access code required</Text><Text style={{ fontSize: 14, lineHeight: 20, color: '#475569' }}>This is a private event. Enter the code supplied by the organiser to register.</Text></View></View>
            <Pressable accessibilityRole="button" onPress={() => register()} style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center', backgroundColor: '#ff5900', borderRadius: 12 }}><Text style={{ fontSize: 14, fontWeight: '400' }}>Unlock registration</Text></Pressable>
          </View>}
          {registrations.length > 0 ? <RegistrationEntries manageRequested={manageRequested} onManageOpened={() => setManageRequested(false)} event={event} divisions={divisions} registrations={registrations} profiles={profiles} onManage={register} onRefresh={load} allowNewRegistration={allowNewRegistration} /> : !league && !teamRegistration && !isClubLeague && !archivedLeague && (<Accordion title="Divisions" icon="trophy">{divisions.length ? divisions.map(d => <View key={d.id} style={{ gap: 6 }}><Text style={{ color: '#0f172a', fontSize: 15, fontWeight: '400' }}>{d.name}</Text><Text style={{ color: '#64748b', fontSize: 13 }}>{[d.gender, d.format].filter(Boolean).join(' · ')} · {formatMoney(entryFee(event, d))} per player</Text><Text style={{ color: '#64748b', fontSize: 13 }}>{plainText(d.details)}</Text></View>) : <Text style={{ fontSize: 14, color: '#64748b' }}>{event.is_weekly ? 'Open entries' : 'No divisions setup yet'}</Text>}<LightButton label="View players" onPress={() => setTab('Players')} /></Accordion>)}
          <Accordion title="Event Information" icon="doc.text"><EventInformation event={event} /></Accordion>
          {!league && !teamRegistration && !isClubLeague && !archivedLeague && <Accordion title="Top Seeds" icon="crown" accessory={<View style={{ flexDirection: 'row', backgroundColor: '#f3f4f6', borderRadius: 20, padding: 2 }}>{['Men', 'Women'].map(g => <Pressable key={g} accessibilityRole="button" accessibilityState={{ selected: g === gender }} onPress={() => setGender(g)} hitSlop={{ top: 10, bottom: 10 }} style={{ paddingHorizontal: 9, paddingVertical: 7, borderRadius: 18, backgroundColor: gender === g ? accent : 'transparent' }}><Text style={{ fontSize: 10, fontWeight: '400', color: gender === g ? '#000' : '#6b7280' }}>{g.toUpperCase()}</Text></Pressable>)}</View>}>
            <TopSeedRows groups={teams} gender={gender} loading={Boolean(event.is_manual && divisions.length && !eventSeeds && loading)} failed={eventSeeds?.failed} />
          </Accordion>}
          {!!(event.courts || event.balls || event.draw_released || event.cut_off_times || event.tournament_director || event.referees) && <Accordion title="Tournament Details" icon="rectangle.split.2x2"><TournamentDetails event={event} /></Accordion>}
          {!!event.description && <Accordion title="About This Event" icon="doc.text"><EventRichText html={event.description} /></Accordion>}
          {!!(event.contact_details || event.organiser_phone || event.organiser_email) && <Accordion title="Contact" icon="phone">{!!event.contact_details && <Text style={{ color: '#334155', fontSize: 14, lineHeight: 20 }}>{event.contact_details}</Text>}{[{ value: event.organiser_phone, icon: 'phone' as const, url: `tel:${event.organiser_phone}` }, { value: event.organiser_email, icon: 'envelope' as const, url: `mailto:${event.organiser_email}` }].filter(item => item.value).map(item => <Pressable key={item.icon} accessibilityRole="link" onPress={() => void runAction(() => Linking.openURL(item.url))} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}><EventIcon name={item.icon} color="#64748b" /><Text style={{ color: '#1e293b', fontSize: 14, flexShrink: 1 }}>{item.value}</Text></Pressable>)}</Accordion>}
          <Accordion title="Location" icon="mappin.and.ellipse" accessory={<Pressable accessibilityRole="button" onPress={directions} hitSlop={8} style={{ backgroundColor: accent, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}><Text style={{ fontSize: 10, color: '#fff' }}>DIRECTIONS</Text></Pressable>}><EventLocation event={event} selectedVenue={selectedVenue} onSelectVenue={setSelectedVenue} onDirections={directions} /></Accordion>
          {!isClubLeague && !!event.points_breakdown && <Accordion title="Points Breakdown" icon="trophy"><EventRichText html={event.points_breakdown} /></Accordion>}
          <PrizeMoney event={event} />
          {!!event.rules_regs && <Accordion title="Rules & Regulations" icon="doc.text"><EventRichText html={event.rules_regs} /></Accordion>}
          {!!event.sanctioning_details && <Accordion title="Sanctioning Details" icon="checkmark.circle"><EventRichText html={event.sanctioning_details} /></Accordion>}
          {(sponsors.length > 0 || organisation?.logo_url) && <Accordion title="Sponsors" icon="photo"><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>{[...(organisation?.logo_url ? [{ url: organisation.logo_url, action: () => organisation.slug && void runAction(() => openSitePath(`/organisations/${organisation.slug}`)), label: organisation.name }] : []), ...sponsors.map(url => ({ url, action: undefined, label: 'Sponsor' }))].map((item, i) => <Pressable key={`${item.url}-${i}`} accessibilityRole={item.action ? 'button' : 'image'} accessibilityLabel={item.label} disabled={!item.action} onPress={item.action} style={{ width: '29%', aspectRatio: 1.5, borderRadius: 12, borderWidth: 1, borderColor: '#f3f4f6', backgroundColor: '#f9fafb', padding: 12 }}><Image source={{ uri: item.url }} style={{ width: '100%', height: '100%' }} contentFit="contain" /></Pressable>)}</View></Accordion>}
          <EventWeatherSection event={event} />
          {!!event.withdrawal_substitution && <Accordion title="Withdrawal & Substitution" icon="exclamationmark.circle"><EventRichText html={event.withdrawal_substitution} /></Accordion>}

        </>}
        {league && leagueSection && <NativeTeamLeague key={event.id} season={league} section={leagueSection} matchId={matchId} onRefreshPublic={load} />}
        {archiveSection && <LightButton label={`View league ${archiveSection.toLowerCase()} on 4M`} role="link" onPress={() => openLeagueArchive(tab)} />}
        {showClubCompetition && clubSection && (clubCompetition
          ? <ClubLeagueRoundView key={clubCompetition.eventId} round={clubCompetition} tab={tab} poolId={pool} roundId={roundId} matchId={matchId}
            readOnly={Boolean(cancelledClub)} onRefreshResult={cancelledClub ? undefined : refreshClubScore} onRefreshPublic={cancelledClub ? undefined : load} />
          : loading ? <ActivityIndicator accessibilityLabel="Loading Club League" color={loadingBlue} />
            : <><Notice title={clubRegistration ? 'Club League round awaiting publication' : 'Club League archive unavailable'} />
              {clubScope && <LightButton label="View on RankedIn" onPress={() => void runAction(() => Linking.openURL(clubScope.url))} />}</>)}
        {!league && !showClubCompetition && !archivedLeague && tab === 'Players' && <>{!event.is_manual ? <HistoricalTournamentEntries key={event.id} event={event} profiles={profiles} refreshKey={request.current}
          fallback={<LightButton label="View entry list on website" onPress={() => void runAction(() => openSitePath(`/calendar/${event.slug || event.id}?tab=players`, { forceBrowser: true }))} />} />
          : publicError ? <LightEmpty title="Players could not load" text={publicError} /> : teams.length ? teams.map(group => <TeamDivisionCard key={group.division.id} group={group} />) : <LightEmpty title="No players yet" text="Registered players will appear here." />}</>}
        {!league && !showClubCompetition && !archivedLeague && (tab === 'Draws' || tab === 'Results') && <>
          {loading ? <ActivityIndicator accessibilityLabel="Loading published draws" color={loadingBlue} /> : drawError ? <LightEmpty title="Tournament draws unavailable" text={drawError} /> : <>
            {drawStatus.source !== 'none' ? <TournamentDraw event={event} source={drawStatus.source} directory={profiles} divisionId={divisionId} choiceId={drawChoiceId} matchId={matchId} results={tab === 'Results'} refreshKey={request.current} /> : <LightEmpty icon={tab === 'Draws' ? 'point.3.connected.trianglepath.dotted' : 'trophy'} title={tab === 'Draws' ? 'Draws Coming Soon' : 'No Results Yet'} text={tab === 'Draws' ? 'Draws will be released shortly before the tournament begins.' : 'Tournament results will appear here once matches are completed.'} />}
          </>}
        </>}
        {tab === 'Media' && <EventMedia key={event.id} event={event} onAction={runAction} />}
        {tab === 'Activity' && <EventActivity event={event} directory={profiles} refreshKey={request.current} showTournamentCompetition={!archivedLeague} />}

      </View>}
    </ScrollView></TourScrollScope>
    <Modal visible={posterOpen} transparent animationType="fade" onRequestClose={() => setPosterOpen(false)}><Pressable accessibilityRole="button" accessibilityLabel="Close event poster" onPress={() => setPosterOpen(false)} style={{ flex: 1, backgroundColor: '#000d', paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12, paddingHorizontal: 16 }}><View style={{ alignItems: 'flex-end' }}><Ionicons name="close" size={28} color="#fff" /></View>{!!posterUrl && <Image source={{ uri: posterUrl }} style={{ flex: 1, width: '100%' }} contentFit="contain" />}</Pressable></Modal>

  </View></EventAccent>;
}
function LightButton({ label, onPress, role = 'button' }: { label: string; onPress: () => void; role?: 'button' | 'link' }) { const accent = useEventAccent(); return <Pressable accessibilityRole={role} onPress={onPress} style={{ backgroundColor: accent, minHeight: 44, padding: 12, borderRadius: 10, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: onAccent(accent), fontSize: 13, fontWeight: '400' }}>{label}</Text></Pressable>; }
function LightEmpty({ title, text, icon }: { title: string; text: string; icon?: EventIconName }) { return <View style={{ padding: 24, paddingVertical: 64, borderRadius: 16, backgroundColor: '#fff', borderWidth: 1, borderColor: '#f3f4f6', alignItems: 'center', gap: 10 }}>{icon && <EventIcon name={icon} color="#e5e7eb" size={48} />}<Text style={{ color: '#0f172a', fontSize: 16, fontWeight: '500' }}>{title}</Text><Text style={{ color: '#65726B', fontSize: 14, lineHeight: 20, textAlign: 'center' }}>{text}</Text></View>; }
