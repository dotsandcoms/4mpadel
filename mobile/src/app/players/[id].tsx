import { PlayerMessageButton } from '@/components/messaging/entry-buttons';
import { trackEvent } from '@/lib/analytics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Modal, Pressable, RefreshControl, ScrollView, Share, Text, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetchPublicPlayer, publicRank, playerPoints, pointsGain, instagramUrl, sapaMainRanking, type PublicPlayer, type PublicRanking } from '@/lib/players';
import { fetchPlayerRankingSnapshot, trophySeason } from '@/lib/player-results';
import { fetchNativeCircuitPlayerStandings, fetchNativeSapaPlayerRankings, projectCircuitPlayerRankings } from '@/lib/rankings';
import { resolveSapaMainRanking } from '@/lib/sapa-main-ranking';
import { nativeSapaMainRankingCategoryFromStoredIds } from '@/lib/sapa-main-ranking-edition';
import { useForegroundClock } from '@/hooks/use-foreground-clock';
import { fetchPlayerMatches, matchKey, type MatchLists } from '@/lib/matches';
import { fetchPublicPlayerNativeMatches, type NativePlayerMatch } from '@/lib/player-native-matches';
import { siteUrl } from '@/lib/site';
import { LocalFollowButton } from '@/components/players/local-follow-button';
import { PlayerFollowerCount } from '@/components/players/player-follower-count';
import { PlayerOverview, PlayerForm, PlayerMatchCard } from '@/components/players/profile-sections';
import { PlayerTournamentResults } from '@/components/players/player-tournament-results';
import { NativeRankingResults, nativeRankingResultSelection, type NativeRankingResultSelection } from '@/components/players/native-ranking-results';
import { PlayerTrophyShelf } from '@/components/players/player-trophy-shelf';
import { usePlayerTrophies } from '@/hooks/use-player-trophies';
import { loadingBlue, lightBrand as b } from '@/theme/tokens';
import { fetchMyFipLink } from '@/lib/player-fip-link';
import { lookupOfficialFipProfile, searchProPlayers, localPlayerCountryFlag, type OfficialFipProfile, type PlayerFipLink } from '@/lib/player-hub';
import type { ProPlayer } from '@/lib/pro-padel';

const card = { padding: 16, gap: 10, backgroundColor: b.elevated, borderRadius: 16, borderWidth: 1, borderColor: b.edge } as const;
const noArchivedRankings: PublicRanking[] = [];
export default function PlayerProfile() {
  const { id, section, rankingCategory, rankingRevision } = useLocalSearchParams<{ id: string; section?: string; rankingCategory?: string; rankingRevision?: string }>(); const safe = useSafeAreaInsets(); const router = useRouter();
  const [player, setPlayer] = useState<PublicPlayer | null>(null); const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [shareError, setShareError] = useState('');
  const initialTab = section === 'results' ? 'Results' : section === 'rankings' ? 'Rankings' : 'Overview';
  const [tab, setTab] = useState(initialTab); const [ranking, setRanking] = useState<PublicRanking | null>(null); const [photo, setPhoto] = useState<string | null>(null);
  const [matches, setMatches] = useState<MatchLists | null>(null); const [matchError, setMatchError] = useState(''); const request = useRef(0);
  const [fipLink, setFipLink] = useState<PlayerFipLink | null>(null);
  const [fipLive, setFipLive] = useState<ProPlayer | null>(null);
  const [officialFip, setOfficialFip] = useState<OfficialFipProfile | null>(null);
  const [followerRefresh, setFollowerRefresh] = useState(0);
  const [liveRanking, setLiveRanking] = useState<PublicRanking | null>(null);
  const [sapaRankingSource, setSapaRankingSource] = useState<{ key: number; published: Awaited<ReturnType<typeof fetchNativeSapaPlayerRankings>> }>();
  const [circuitRanking, setCircuitRanking] = useState<{
    key: number;
    published?: Awaited<ReturnType<typeof fetchNativeCircuitPlayerStandings>>;
  }>();
  const [rankingRefreshError, setRankingRefreshError] = useState(false);
  const [selectedResults, setSelectedResults] = useState<NativeRankingResultSelection | 'legacy' | null>(null);
  const refreshKey = useForegroundClock(5 * 60 * 1000);
  const load = useCallback(async () => { const current = ++request.current; setLoading(true); setError(''); setPlayer(null); setMatches(null); setMatchError('');
    setFipLink(null); setFipLive(null); setOfficialFip(null); setLiveRanking(null); setSapaRankingSource(undefined); setRankingRefreshError(false); setCircuitRanking(undefined);
    try { const next = await fetchPublicPlayer(id); if (current !== request.current) return; setPlayer(next);
      void fetchMyFipLink(next.id).then(link => {
        if (current !== request.current) return;
        setFipLink(link);
        if (link?.fip_player_id) void searchProPlayers('', 'all', 1, link.fip_player_id)
          .then(result => { if (current === request.current && result.players[0]?.id === link.fip_player_id) setFipLive(result.players[0]); })
          .catch(() => {});
        if (link?.fip_profile_url) void lookupOfficialFipProfile(link.fip_profile_url)
          .then(profile => { if (current === request.current) setOfficialFip(profile); })
          .catch(() => {});
      }).catch(() => {});
    } catch (e) { if (current === request.current) setError(e instanceof Error ? e.message : 'Player could not be loaded.'); }
    finally { if (current === request.current) setLoading(false); }
  }, [id]);
  useEffect(() => { setTab(initialTab); setRanking(null); void load(); return () => { request.current++; }; }, [load, initialTab]);
  useEffect(() => { setSelectedResults(null); }, [id, initialTab, rankingCategory, rankingRevision]);
  const linkedPlayerId = player?.rankedin_id;
  const publicPlayerId = player?.id;
  useEffect(() => {
    if (tab !== 'Matches' || !publicPlayerId) return;
    const controller = new AbortController();
    setMatchError('');
    setMatches(previous => previous?.upcoming.length ? { ...previous, upcoming: [] } : previous);
    void fetchPlayerMatches(linkedPlayerId, {
      localPlayerId: publicPlayerId, signal: controller.signal,
      onArchivedHistory: history => {
        if (!controller.signal.aborted) setMatches({ upcoming: [], ...history });
      },
    }).then(rows => { if (!controller.signal.aborted) setMatches(rows); })
      .catch(() => { if (!controller.signal.aborted) setMatchError('Published matches could not be loaded. Pull down to retry.'); });
    return () => controller.abort();
  }, [tab, publicPlayerId, linkedPlayerId, refreshKey]);
  const gallery = [...new Set([player?.image_url, ...(player?.additional_images || [])].filter((url): url is string => !!url))];
  const savedSapaRanking = player ? sapaMainRanking(player) : null;
  useEffect(() => {
    if (!player) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetchNativeSapaPlayerRankings(player, signal).then(published => {
      if (signal.aborted) return;
      setSapaRankingSource({ key: refreshKey, published });
      setRankingRefreshError(false);
    }).catch(() => {
      if (!signal.aborted) setRankingRefreshError(true);
    });
    return () => controller.abort();
  }, [player, refreshKey]);
  useEffect(() => {
    if (!player) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetchNativeCircuitPlayerStandings(player.id, signal).then(published => {
      if (!signal.aborted) setCircuitRanking({ key: refreshKey, published });
    }).catch(() => {
      if (!signal.aborted) setCircuitRanking({ key: refreshKey });
    });
    return () => controller.abort();
  }, [player, refreshKey]);
  const currentSapaRanking = sapaRankingSource?.key === refreshKey ? sapaRankingSource.published : undefined;
  const nativeRanking = currentSapaRanking?.standing;
  const currentCircuitRanking = circuitRanking?.key === refreshKey ? circuitRanking : undefined;
  const circuit = useMemo(() => projectCircuitPlayerRankings(player?.rankings ?? [], currentCircuitRanking?.published), [player, currentCircuitRanking]);
  const legacyRankings = useMemo(() => circuit.legacy.filter(row => {
    const category = nativeSapaMainRankingCategoryFromStoredIds(row)
      ?? resolveSapaMainRanking({ rankings: [row] })?.gender;
    return !category || (currentSapaRanking && !currentSapaRanking.covered.includes(category));
  }), [circuit.legacy, currentSapaRanking]);
  const legacySapaRanking = savedSapaRanking && legacyRankings.includes(savedSapaRanking) ? savedSapaRanking : null;
  const requestedResults = initialTab === 'Results' ? nativeRankingResultSelection(rankingCategory, rankingRevision) : null;
  const sapaResults = nativeRanking?.row && nativeRankingResultSelection(nativeRanking.category, nativeRanking.revision, nativeRanking.edition, nativeRanking.row);
  const nativeResults = circuit.standings.flatMap(entry => {
    const choice = entry.row && nativeRankingResultSelection(entry.category, entry.revision, entry.edition, entry.row);
    return choice ? [choice] : [];
  });
  if (sapaResults) nativeResults.unshift(sapaResults);
  const pinnedResults = selectedResults && selectedResults !== 'legacy' ? selectedResults : requestedResults;
  if (pinnedResults && !nativeResults.some(option => option.key === pinnedResults.key)) nativeResults.unshift(pinnedResults);
  const allowLegacyResults = Boolean(currentSapaRanking && currentCircuitRanking?.published && legacyRankings.length);
  const showLegacyResults = allowLegacyResults && (selectedResults === 'legacy' || !nativeResults.length);
  const activeResults = showLegacyResults ? undefined : nativeResults.find(option => option.key === pinnedResults?.key) ?? nativeResults[0];
  const sapaRanking = nativeRanking === null ? (showLegacyResults ? liveRanking : null) || legacySapaRanking : nativeRanking?.row;
  useEffect(() => {
    if (!showLegacyResults || !player || !legacySapaRanking) return;
    let active = true;
    void fetchPlayerRankingSnapshot(legacySapaRanking, player.rankedin_id, player.id).then(value => {
      if (active) setLiveRanking(value);
    }).catch(() => {
      if (active) { setLiveRanking(null); setRankingRefreshError(true); }
    });
    return () => { active = false; };
  }, [player, refreshKey, legacySapaRanking, showLegacyResults]);
  const trophyPlayer = useMemo(() => player ? { ...player, rankings: legacyRankings } : null, [player, legacyRankings]);
  const trophies = usePlayerTrophies(showLegacyResults ? trophyPlayer : null, refreshKey, noArchivedRankings);
  const displayedPlayer = useMemo(() => trophyPlayer && liveRanking && showLegacyResults ? {
    ...trophyPlayer, rankings: trophyPlayer.rankings.map(row => row === legacySapaRanking ? liveRanking : row),
  } : trophyPlayer, [trophyPlayer, liveRanking, legacySapaRanking, showLegacyResults]);
  const openRankingResults = (choice: NativeRankingResultSelection) => { setSelectedResults(choice); setTab('Results'); };
  const currentFipRank = fipLive?.rank || officialFip?.rank || fipLink?.fip_rank || null;
  const share = async () => { if (!player) return; try { setShareError(''); const result = await Share.share({ title: player.name, message: `${player.name} on 4M Padel\n${siteUrl(`/players?id=${player.id}`)}` }); if (result.action === Share.sharedAction) void trackEvent('share', { content_type: 'local_player', method: 'native' }); } catch { setShareError('Could not open sharing. Please try again.'); } };
  return <View style={{ flex: 1, backgroundColor: b.page }}>
    <Stack.Screen options={{ headerShown: true, headerBackButtonDisplayMode: 'minimal', title: 'Player profile', headerTintColor: b.premium, headerStyle: { backgroundColor: b.page }, headerShadowVisible: false, headerRight: () => <Pressable accessibilityRole="button" accessibilityLabel="Share player profile" disabled={!player} onPress={share} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="share-outline" size={23} color={b.premium} /></Pressable> }} />
    <ScrollView refreshControl={<RefreshControl colors={[loadingBlue]} refreshing={loading} onRefresh={load} tintColor={loadingBlue} />} contentContainerStyle={{ padding: 16, paddingBottom: safe.bottom + 24, gap: 16 }}>
      {loading && !player && <ActivityIndicator color={loadingBlue} />}
      {!!error && <View style={card}><Text accessibilityRole="alert" style={{ color: b.danger }}>{error}</Text><Pressable accessibilityRole="button" onPress={load} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: b.accent }}>Try again</Text></Pressable></View>}
      {!!shareError && <Text accessibilityRole="alert" style={{ color: b.danger }}>{shareError}</Text>}
      {player && <>
        <View style={{ ...card, gap: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Pressable accessibilityRole="button" accessibilityLabel={`View ${player.name}'s photo`} disabled={!player.image_url} onPress={() => setPhoto(player.image_url)} style={{ width: 72, height: 72, borderRadius: 36, overflow: 'hidden', backgroundColor: b.surface, justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: '#0000001A' }}>
              {player.image_url ? <Image source={{ uri: player.image_url }} style={{ width: 72, height: 72 }} contentFit="cover" /> : <Text style={{ fontSize: 28, fontWeight: '600', color: b.accent }}>{player.name.split(/\s+/).map(part => part[0]).slice(0, 2).join('')}</Text>}
            </Pressable>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <Text accessibilityRole="header" style={{ fontSize: 22, lineHeight: 26, fontWeight: '600', color: b.premium }}>{player.name}</Text>
              {!!player.category && <Text style={{ color: b.accent, fontSize: 12, lineHeight: 16, fontWeight: '500' }}>{player.category}</Text>}
              <PlayerFollowerCount compact playerId={player.id} playerName={player.name} refreshKey={followerRefresh} onPress={() => router.push({ pathname: '/followers', params: { playerId: player.id, playerName: player.name } })} />
            </View>
          </View>
          <Text style={{ color: b.muted, fontSize: 12, lineHeight: 18 }}>{[localPlayerCountryFlag(player.nationality), player.home_club].filter(Boolean).join(' · ') || '4M Padel player'}</Text>
          {showLegacyResults && <PlayerTrophyShelf key={player.id} playerName={player.name} season={trophySeason(new Date(refreshKey))} trophies={trophies} />}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 8, borderTopWidth: 1, borderColor: b.edge }}>
            <PlayerMessageButton compact playerId={player.id} name={player.name} />
            <LocalFollowButton playerId={player.id} name={player.name} onFollowChange={() => setFollowerRefresh(value => value + 1)} />
            {!!instagramUrl(player.instagram_link) && <Pressable accessibilityRole="link" accessibilityLabel={`Open ${player.name}'s Instagram`} onPress={() => { const url = instagramUrl(player.instagram_link); if (url) void Linking.openURL(url).catch(() => setShareError('Could not open Instagram. Please try again.')); }} style={{ width: 44, height: 44, marginLeft: 'auto', borderRadius: 12, backgroundColor: b.surface, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="logo-instagram" size={20} color={b.muted} /></Pressable>}
          </View>
        </View>
        <View style={{ ...card, flexDirection: 'row', justifyContent: 'space-around', paddingHorizontal: 8 }}>{[['SAPA rank', sapaRanking ? publicRank(sapaRanking.rank) : '—'], ['Points', playerPoints(sapaRanking?.points)], ['Skill rating', player.skill_rating == null ? '—' : String(player.skill_rating)]].map(([label, value]) => {
          const skill = label === 'Skill rating';
          return <View key={label} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 64, borderRadius: 12, backgroundColor: skill ? '#2449D8' : undefined, padding: skill ? 8 : 0 }}><Text style={{ color: skill ? '#FFFFFF' : b.premium, fontSize: 17, fontWeight: '700' }}>{value}</Text><Text style={{ color: skill ? '#FFFFFF' : b.muted, fontSize: 12, textAlign: 'center' }}>{label}</Text></View>;
        })}</View>
        {nativeRanking && <Text style={{color:b.muted,fontSize:12}}>SAPA edition {nativeRanking.edition}</Text>}
        {rankingRefreshError && <Text style={{color:b.muted,fontSize:12}}>SAPA rankings could not be refreshed. Pull down to try again.</Text>}
        {fipLink && <View style={{ ...card, backgroundColor: '#EAF0FF', borderColor: '#B7C9FF', borderWidth: 1.5, gap: 14 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}><Text style={{ color: '#173FB8', fontSize: 13, fontWeight: '800', letterSpacing: 1 }}>FIP PROFILE</Text><Text style={{ color: '#173FB8', fontSize: 11, fontWeight: '700', backgroundColor: '#D7E2FF', borderRadius: 20, paddingHorizontal: 9, paddingVertical: 5 }}>{fipLink.status === 'verified' ? 'Record verified' : 'Link pending'}</Text></View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            {!!(fipLive?.photoUrl || fipLink.fip_photo_url) && <Image source={{ uri: (fipLive?.photoUrl || fipLink.fip_photo_url)! }} style={{ width: 48, height: 48, borderRadius: 12 }} contentFit="cover" />}
            <View style={{ flex: 1, gap: 3 }}><Text style={{ color: b.premium, fontWeight: '700' }}>{fipLink.fip_player_name}</Text><Text style={{ color: b.muted }}>{[fipLive?.nationality || fipLink.fip_nationality, (fipLive?.hand || fipLink.fip_hand) && `${fipLive?.hand || fipLink.fip_hand}-handed`, (fipLive?.side || fipLink.fip_side) && `${fipLive?.side || fipLink.fip_side} side`].filter(Boolean).join(' · ') || 'FIP player'}</Text></View>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}><Text style={{ color: '#173FB8', fontSize: currentFipRank ? 28 : 17, fontWeight: '800' }}>{currentFipRank ? `#${currentFipRank}` : 'Not listed'}</Text><Text style={{ color: '#425A93', fontSize: 12 }}>Current FIP rank</Text></View>
          {officialFip?.premierBestRank != null && <Text style={{ color: '#294987', fontSize: 13 }}>Premier Padel career best #{officialFip.premierBestRank}</Text>}
          {(fipLive?.points ?? fipLink.fip_points) != null && <Text style={{ color: '#425A93', fontSize: 13 }}>{playerPoints(fipLive?.points ?? fipLink.fip_points)} FIP points</Text>}
          {!!fipLink.fip_profile_url && <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(fipLink.fip_profile_url!).catch(() => setShareError('Could not open FIP profile. Please try again.'))} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: '#2449D8', fontWeight: '700' }}>View official FIP profile ↗</Text></Pressable>}
          <Text style={{ color: '#425A93', fontSize: 12 }}>{fipLink.status === 'verified' ? 'The FIP record and player name were checked automatically. Account ownership was not checked.' : 'This FIP link has not yet passed the automatic source check.'}</Text>
        </View>}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>{['Overview', 'Form', 'Rankings', 'Results', 'Matches', 'Gallery'].map(label => <Pressable key={label} accessibilityRole="tab" accessibilityState={{ selected: tab === label }} onPress={() => setTab(label)} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 22, backgroundColor: tab === label ? b.premium : b.elevated, borderWidth: 1, borderColor: b.edge }}><Text style={{ color: tab === label ? '#FFFFFF' : b.muted, fontSize: 13, fontWeight: '600' }}>{label}</Text></Pressable>)}</ScrollView>
        {tab === 'Overview' && <PlayerOverview player={player} />}
        {tab === 'Form' && <PlayerForm player={player} />}
        {tab === 'Results' && <>
          {nativeResults.length > 0 && (nativeResults.length > 1 || allowLegacyResults) && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {nativeResults.map(choice => <RankingResultChoice key={choice.key} label={choice.label}
              edition={nativeResults.some(other => other !== choice && other.category === choice.category) ? choice.edition || 'Selected edition' : undefined}
              selected={activeResults?.key === choice.key} onPress={() => setSelectedResults(choice)} />)}
            {allowLegacyResults && <RankingResultChoice label="Saved ranking history" selected={showLegacyResults} onPress={() => setSelectedResults('legacy')} />}
          </View>}
          {activeResults ? <NativeRankingResults key={`${player.id}:${activeResults.key}`} playerId={player.id}
            category={activeResults.category} revision={activeResults.revision} label={activeResults.label} edition={activeResults.edition}
            standing={activeResults.standing} refreshKey={refreshKey} />
            : showLegacyResults && displayedPlayer ? <PlayerTournamentResults key={player.id} player={displayedPlayer} trophies={trophies} />
              : rankingRefreshError || (currentCircuitRanking && !currentCircuitRanking.published)
                ? <Empty>Ranking sources could not be loaded. Pull down to try again.</Empty>
                : nativeRanking === undefined || !currentCircuitRanking ? <ActivityIndicator accessibilityLabel="Loading ranking results" color={loadingBlue} />
                  : <Empty>No published ranking results for this player yet.</Empty>}
        </>}
        {tab === 'Rankings' && nativeRanking && <>
          <View style={card}>
            <Text accessibilityRole="header" style={{ color: b.premium, fontWeight: '700' }}>SAPA Main · {nativeRanking.edition}</Text>
            <Text style={{ color: b.muted }}>{nativeRanking.row
              ? `${publicRank(nativeRanking.row.rank)} · ${playerPoints(nativeRanking.row.points)} pts`
              : 'This player has no standing in this edition.'}</Text>
            {sapaResults && <ViewRankingResults label={sapaResults.label} onPress={() => openRankingResults(sapaResults)} />}
          </View>
        </>}
        {tab === 'Rankings' && <>
          {!currentCircuitRanking && <ActivityIndicator accessibilityLabel="Loading circuit rankings" color={loadingBlue} />}
          {currentCircuitRanking && !currentCircuitRanking.published && <Empty>Circuit rankings could not be refreshed. Pull down to try again.</Empty>}
          {circuit.standings.map(({ category, organisation, label, edition, revision, row }) => {
            const choice = row && nativeRankingResultSelection(category, revision, edition, row);
            return <View key={category} style={card}>
              <Text accessibilityRole="header" style={{ color: b.premium, fontWeight: '700' }}>{organisation} · {label}</Text>
              <Text style={{ color: b.muted }}>Published by 4M · {edition}</Text>
              <Text style={{ color: b.premium }}>{row
                ? `${publicRank(row.rank)} · ${row.points.toLocaleString('en-ZA')} pts`
                : 'This player has no standing in this edition.'}</Text>
              {choice && <ViewRankingResults label={choice.label} onPress={() => openRankingResults(choice)} />}
            </View>;
          })}
          {currentCircuitRanking?.published && nativeRanking === null && !circuit.standings.length && !legacyRankings.length && <Empty>No published rankings for this player yet.</Empty>}
          {nativeRanking && legacyRankings.length > 0 && <Heading>Saved ranking history</Heading>}
          {displayedPlayer?.rankings.map((row, index) => <SavedRankingCard key={index} ranking={row} expanded={ranking === row}
            onPress={() => setRanking(ranking === row ? null : row)} />)}
          {circuit.archived.some(row => row.details?.length) && <Heading>Saved RankedIn results</Heading>}
          {circuit.archived.filter(row => row.details?.length).map((row, index) => <SavedRankingCard key={`archived-${index}`} ranking={row} archived expanded={ranking === row}
            onPress={() => setRanking(ranking === row ? null : row)} />)}
        </>}
        {tab === 'Matches' && <>
          <RecentNativeMatches key={player.id} playerId={player.id} hasLinkedHistory={Boolean(player.rankedin_id)} refreshKey={refreshKey} />
          {matchError ? <Empty>{matchError}</Empty> : !matches ? <ActivityIndicator color={loadingBlue} /> : <>
            {matches.upcomingIncomplete && <Empty>Some published fixtures could not be loaded.</Empty>}
            <View style={{ gap: 12 }}><Heading>Upcoming fixtures</Heading>
              {matches.upcoming.length ? matches.upcoming.map((match, index) => <PlayerMatchCard key={matchKey(match, index)} match={match} upcoming />)
                : <Text style={{ color: b.muted }}>No upcoming fixtures published.</Text>}
            </View>
            {player.rankedin_id && <View style={{ gap: 12 }}><Heading>Recent results</Heading>
              {matches.past.length ? matches.past.map((match, index) => <PlayerMatchCard key={matchKey(match, index)} match={match} />)
                : <Text style={{ color: b.muted }}>No published matches.</Text>}
            </View>}
          </>}
        </>}
        {tab === 'Gallery' && <>{!gallery.length ? <Empty>No photos added yet.</Empty> : <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>{gallery.map((uri, index) => <Pressable key={uri} accessibilityRole="button" accessibilityLabel={`Open photo ${index + 1}`} onPress={() => setPhoto(uri)} style={{ width: '47%', aspectRatio: 1, borderRadius: 16, overflow: 'hidden', backgroundColor: b.surface }}><Image source={{ uri }} style={{ width: '100%', height: '100%' }} contentFit="cover" /></Pressable>)}</View>}</>}
      </>}
    </ScrollView>
    <Modal visible={!!photo} animationType="fade" onRequestClose={() => setPhoto(null)}><View style={{ flex: 1, backgroundColor: b.page, paddingTop: safe.top, paddingBottom: safe.bottom }}><Pressable accessibilityRole="button" accessibilityLabel="Close photo" onPress={() => setPhoto(null)} style={{ alignSelf: 'flex-end', minHeight: 48, minWidth: 64, justifyContent: 'center' }}><Text style={{ color: b.accent }}>Done</Text></Pressable>{photo && <Image source={{ uri: photo }} style={{ flex: 1 }} contentFit="contain" />}</View></Modal>
  </View>;
}

function RankingResultChoice({ label, edition, selected, onPress }: { label: string; edition?: string; selected: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="tab" accessibilityState={{ selected }} onPress={onPress}
    style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 11, paddingVertical: 6, borderRadius: 12, backgroundColor: selected ? b.premium : b.elevated, borderWidth: 1, borderColor: b.edge }}>
    <Text style={{ color: selected ? '#FFFFFF' : b.premium, fontSize: 13, fontWeight: '700' }}>{label}</Text>
    {!!edition && <Text style={{ color: selected ? '#FFFFFF' : b.muted, fontSize: 11 }}>{edition}</Text>}
  </Pressable>;
}

function ViewRankingResults({ label, onPress }: { label: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={`View ranking results for ${label}`} onPress={onPress} style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}>
    <Text style={{ color: b.accent, fontWeight: '700' }}>View ranking results</Text>
  </Pressable>;
}

function SavedRankingCard({ ranking, archived = false, expanded, onPress }: {
  ranking: PublicRanking; archived?: boolean; expanded: boolean; onPress: () => void;
}) {
  return <View style={card}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={onPress} style={{ minHeight: 48, flexDirection: 'row', gap: 12, alignItems: 'center' }}>
      <View style={{ flex: 1, gap: 5 }}>
        <Text style={{ color: b.accent, fontWeight: '700' }}>{ranking.org || 'Ranking'}</Text>
        <Text style={{ color: b.premium }}>{[ranking.age_group || ranking.division, ranking.match_type].filter(Boolean).join(' · ')}</Text>
      </View>
      {!archived && <View style={{ alignItems: 'flex-end', gap: 5 }}>
        <Text style={{ color: b.premium, fontWeight: '700' }}>{publicRank(ranking.rank)}</Text>
        <Text style={{ color: b.muted }}>{playerPoints(ranking.points)} pts</Text>
      </View>}
      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={b.muted} />
    </Pressable>
    {expanded && <>
      <Text style={{ color: b.muted, fontSize: 12 }}>TOURNAMENT RESULTS</Text>
      {ranking.details?.length ? ranking.details.map((result, index) => <View key={index}
        style={{ paddingVertical: 12, borderTopWidth: 1, borderColor: b.edge, flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 1, gap: 5 }}>
          <Text style={{ color: b.premium, fontWeight: '600' }}>{result.name || 'Tournament'}</Text>
          <Text style={{ color: b.muted, fontSize: 12 }}>{[result.date, result.class, result.place ? `Place ${result.place}` : ''].filter(Boolean).join(' · ')}</Text>
        </View>
        <Text style={{ color: b.accent }}>{pointsGain(result.points)}</Text>
      </View>) : <Text style={{ color: b.muted }}>No points breakdown published.</Text>}
    </>}
  </View>;
}

function RecentNativeMatches({ playerId, hasLinkedHistory, refreshKey }: { playerId: string; hasLinkedHistory: boolean; refreshKey: number }) {
  const [results, setResults] = useState<NativePlayerMatch[] | null>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    fetchPublicPlayerNativeMatches(playerId, controller.signal)
      .then(rows => { if (!controller.signal.aborted) setResults(rows); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => { controller.abort(); };
  }, [playerId, refreshKey]);

  if (error) return <Empty>4M match results could not be loaded. Pull down to retry.</Empty>;
  if (results === undefined) return <ActivityIndicator accessibilityLabel="Loading 4M match results" color={loadingBlue} />;
  if (results === null) return hasLinkedHistory ? null : <Empty>4M match history is unavailable.</Empty>;
  if (!results.length) return hasLinkedHistory ? null : <Empty>No published matches.</Empty>;
  return <View style={{ gap: 12 }}>
    <Heading>Recent 4M results</Heading>
    {results.map(({ id, match, retired }) => <View key={id} style={{ gap: 4 }}>
      {retired && <Text style={{ color: b.muted }}>Retirement</Text>}
      <PlayerMatchCard match={match} />
    </View>)}
  </View>;
}

function Heading({ children }: { children: React.ReactNode }) { return <Text accessibilityRole="header" style={{ color: b.premium, fontSize: 16, fontWeight: '700' }}>{children}</Text>; }
function Empty({ children }: { children: React.ReactNode }) { return <View style={card}><Text style={{ color: b.muted, lineHeight: 23 }}>{children}</Text></View>; }
