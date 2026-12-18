import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, AppState, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import type { EventDetail } from '@/lib/events';
import type { RankedPlayer } from '@/lib/event-teams';
import type { EventDrawStatus } from '@/lib/event-draws';
import { drawMatchWhen, orderedResultRounds, type DrawChoice, type DrawMatch, type DrawPerson, type DrawRound, type DrawSection, type DrawTeam } from '@/lib/tournament-draw';
import { fetchTournamentDraw, fetchTournamentDrawChoices } from '@/lib/tournament-draw-data';
import { localPlayerCountryFlag } from '@/lib/player-hub';
import { loadingBlue, lightBrand as b } from '@/theme/tokens';
import { supabase } from '@/lib/supabase';
import { DivisionPicker } from './division-picker';
import { ZoomableDraw } from './zoomable-draw';
import { exportEventPdf, read4mPdfLogo } from '@/lib/event-pdf-export';
import { tournamentDrawPdf } from '@/lib/tournament-draw-export';

const BLUE = '#2449D8';
function Player({ player, winner = false, linkPlayers, onPlayerOpen }: { player: DrawPerson; winner?: boolean; linkPlayers: boolean; onPlayerOpen?: () => void }) {
  const router = useRouter(), [failed, setFailed] = useState(false);
  const flag = localPlayerCountryFlag(player.country);
  const content = <>
    {player.photo && !failed ? <Image source={{ uri: player.photo }} contentFit="cover" contentPosition="top" onError={() => setFailed(true)} style={s.portrait} />
      : <View style={[s.portrait, s.initialsBox]}><Text style={s.initials}>{player.name.split(/\s+/).slice(0, 2).map(word => word[0]).join('')}</Text></View>}
    <Text style={[s.playerName, winner && s.winningName]}>{flag ? `${flag} ` : ''}{player.name}</Text>
  </>;
  const id = player.id;
  if (!linkPlayers || !id) return <View style={s.person}>{content}</View>;
  return <Pressable accessibilityRole="button" accessibilityLabel={`View ${player.name}`}
    onPress={() => { onPlayerOpen?.(); router.push({ pathname: '/players/[id]', params: { id } }); }} style={s.person}>{content}</Pressable>;
}
function Team({ team, scores, winner, winnerLabel, completed, summary, linkPlayers, onPlayerOpen }: {
  team: DrawTeam; scores: number[]; winner: boolean; winnerLabel: string; completed: boolean; summary: boolean;
  linkPlayers: boolean; onPlayerOpen?: () => void;
}) {
  return <View style={[s.team, winner && s.winner]}>
    {(completed || !!scores.length) && <View style={s.teamHeader}>
      <View style={s.teamLabel}>{winner && <Ionicons name="checkmark-circle" size={14} color={b.padel} />}<Text accessibilityRole={winner ? 'header' : undefined} style={[s.teamLabelText, winner && s.winnerLabel]}>{winner ? winnerLabel : completed ? 'OPPONENTS' : ''}</Text></View>
      {!summary && <View style={s.scores}>{scores.map((_, i) => <Text key={i} style={[s.setLabel, winner && s.winnerSetLabel]}>S{i + 1}</Text>)}</View>}
    </View>}
    <View style={s.teamRow}>
      <View style={s.people}>{team.players.length ? team.players.map((player, i) => <Player key={`${player.id || player.name}:${player.photo}:${i}`} player={player} winner={winner} linkPlayers={linkPlayers} onPlayerOpen={onPlayerOpen} />) : <Text style={s.pending}>{team.placeholder}</Text>}</View>
      {!!team.seed && <Text accessibilityLabel={`Seed ${team.seed}`} style={[s.seed, winner && s.winnerSetLabel]}>({team.seed})</Text>}
      <View style={s.scores}>{scores.map((score, i) => <Text key={i} style={[s.score, winner && s.winnerScore]}>{score}</Text>)}</View>
    </View>
  </View>;
}
export function TournamentDrawMatch({ match, roundLabel, highlighted = false, linkPlayers = true, onPlayerOpen }: {
  match: DrawMatch; roundLabel?: string; highlighted?: boolean; linkPlayers?: boolean; onPlayerOpen?: () => void;
}) {
  const when = drawMatchWhen(match.start);
  const winner = match.completed ? match.winner : null;
  const order = winner === 2 ? [2, 1] : [1, 2];
  const winnerLabel = match.status === 'Walkover' ? 'ADVANCED BY WALKOVER' : match.status === 'Bye' ? 'ADVANCED' : 'WINNERS';
  return <View style={[s.match, highlighted && s.highlighted]}>
    {!!roundLabel && <Text accessibilityRole="header" style={s.matchRound}>{roundLabel}</Text>}
    <View style={s.matchHeader}><Text style={[s.status, match.completed && s.final, match.status === 'Live' && { color: '#BB342A' }]}>{match.status.toUpperCase()}</Text>{match.summary && <Text style={s.summary}>MATCH TOTAL</Text>}{!linkPlayers && <Ionicons name="expand-outline" size={14} color={b.muted} />}</View>
    {order.map((side, index) => <View key={side}>
      {index > 0 && <View style={s.divider} />}
      <Team team={side === 1 ? match.one : match.two} scores={match.scores.map(score => score[side - 1])} winner={winner === side} winnerLabel={winnerLabel} completed={match.completed && winner !== null} summary={match.summary} linkPlayers={linkPlayers} onPlayerOpen={onPlayerOpen} />
    </View>)}
    <View style={s.matchFooter}><Ionicons name="time-outline" size={14} color={b.muted} /><Text style={s.when}>{when || 'Time to be confirmed'}</Text></View>
    {!!match.court && <View style={s.courtRow}><Ionicons name="location-outline" size={14} color={b.muted} /><Text style={s.court}>{match.court}</Text></View>}
  </View>;
}
function GroupStandings({ standings }: Pick<DrawSection, 'standings'>) {
  if (!standings.length) return <Text style={s.emptyCopy}>Group standings will appear here when published.</Text>;
  const started = standings.some(row => row.played > 0);
  const review = started && standings.some(row => row.needsReview);
  return <View style={s.standings}>
    <View style={s.standingHeader}>
      <Text accessibilityRole="header" style={s.columnLabel}>Group standings</Text>
      {['P', 'W', 'L', 'Pts'].map(label => <Text key={label} style={[s.tableNumber, s.tableLabel]}>{label}</Text>)}
    </View>
    {standings.map(row => {
      const rank = started && !row.needsReview ? row.position : null;
      const names = row.team.players.map(player => player.name).join(' and ') || row.team.placeholder;
      const position = rank ? `Position ${rank}` : started && row.needsReview ? 'Tie under review' : 'Unranked';
      return <View key={row.id} accessible style={s.standingRow}
        accessibilityLabel={`${position}, ${names}, played ${row.played}, won ${row.won}, lost ${row.lost}, ${row.points} points`}>
        <Text style={s.position}>{rank ?? '–'}</Text>
        <View style={s.standingTeam}>
          {row.team.players.length ? row.team.players.map((player, index) => {
            const flag = localPlayerCountryFlag(player.country);
            return <Text key={index} style={s.standingName}>{flag ? `${flag} ` : ''}{player.name}</Text>;
          }) : <Text style={s.standingName}>{row.team.placeholder}</Text>}
        </View>
        {[row.played, row.won, row.lost, row.points].map((value, i) =>
          <Text key={i} style={[s.tableNumber, i === 3 && s.winningScore]}>{value}</Text>)}
      </View>;
    })}
    <Text style={s.standingNote}>P played · W won · L lost · Pts points</Text>
    {!started && <Text style={s.standingNote}>Positions appear after the first result.</Text>}
    {review && <Text style={s.standingNote}>Tied positions await organiser review.</Text>}
  </View>;
}

export function TournamentDrawBoard({ sections, results = false, matchId, onPlayerOpen }: { sections: DrawSection[]; results?: boolean; matchId?: string; onPlayerOpen?: () => void }) {
  const [sectionId, setSectionId] = useState(''), [roundId, setRoundId] = useState(''), [visible, setVisible] = useState(24);
  const [showPending, setShowPending] = useState(false);
  const [showStandings, setShowStandings] = useState(false);
  const focusMatch = matchId;
  const available = useMemo(() => results ? sections.map(section => ({ ...section, rounds: orderedResultRounds(section.rounds.map(round => ({ ...round, matches: round.matches.filter(m => m.completed) })).filter(round => round.matches.length)) })).filter(section => section.rounds.length || section.standings.some(row => row.played > 0)) : sections, [sections, results]);
  const section = available.find(x => x.id === sectionId) || available.find(x => x.rounds.some(r => r.matches.some(m => m.id === focusMatch))) || available[0];
  const round = section?.rounds.find(x => x.id === roundId) || section?.rounds.find(r => r.matches.some(m => m.id === focusMatch)) || section?.rounds[0];
  useEffect(() => { setSectionId(''); setRoundId(''); setShowStandings(false); }, [matchId]);
  useEffect(() => {
    setSectionId(previous => available.some(item => item.id === previous) ? previous : '');
    setRoundId(previous => section?.rounds.some(item => item.id === previous) ? previous : '');
  }, [sections, results]);
  useEffect(() => { setVisible(24); setShowPending(false); }, [section?.id, round?.id]);
  const pending = round?.matches.filter(m => !m.completed && !m.one.players.length && !m.two.players.length && !m.scores.length && m.status !== 'Live') || [];
  const displayed = round?.matches.filter(m => showPending || !pending.includes(m) || m.id === focusMatch) || [];
  // Open the requested match at the top, even in a large group or bracket.
  const focusedIndex = focusMatch ? displayed.findIndex(m => m.id === focusMatch) : -1;
  if (focusedIndex > 0) displayed.unshift(...displayed.splice(focusedIndex, 1));
  if (!section) return <View style={s.empty}><Ionicons name="trophy-outline" size={32} color={b.faint} /><Text style={s.emptyTitle}>{results ? 'No results yet' : 'Draw being prepared'}</Text><Text style={s.emptyCopy}>{results ? 'Completed matches will appear here as results are published.' : 'This draw will appear here when the organiser publishes it.'}</Text></View>;
  const group = section.kind === 'group';
  const standingsOpen = group && (showStandings || !round);
  return <View style={s.board}>
    {available.length > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips}>{available.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected: item.id === section.id }} onPress={() => { setSectionId(item.id); setRoundId(''); }} style={[s.chip, item.id === section.id && s.selectedChip]}><Text style={[s.chipText, item.id === section.id && s.selectedChipText]}>{item.name}</Text></Pressable>)}</ScrollView>}
    <View style={s.sectionHeader}><Text accessibilityRole="header" style={s.sectionTitle}>{section.name}</Text><Text style={s.matchCount}>{section.rounds.reduce((sum, r) => sum + r.matches.length, 0)} {section.rounds.reduce((sum, r) => sum + r.matches.length, 0) === 1 ? 'match' : 'matches'}</Text></View>
    {group && <View style={s.groupTabs}>
      {round && <Pressable accessibilityRole="tab" accessibilityState={{ selected: !standingsOpen }}
        onPress={() => setShowStandings(false)} style={[s.roundChip, !standingsOpen && s.activeRound]}>
        <Text style={[s.roundText, !standingsOpen && s.activeRoundText]}>Group matches</Text>
      </Pressable>}
      <Pressable accessibilityRole="tab" accessibilityState={{ selected: standingsOpen }}
        onPress={() => setShowStandings(true)} style={[s.roundChip, standingsOpen && s.activeRound]}>
        <Text style={[s.roundText, standingsOpen && s.activeRoundText]}>Standings</Text>
      </Pressable>
    </View>}
    {standingsOpen && <GroupStandings standings={section.standings} />}
    {!!round && !standingsOpen && <>
      {!group && <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips}>{section.rounds.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected: item.id === round.id }} onPress={() => setRoundId(item.id)} style={[s.roundChip, item.id === round.id && s.activeRound]}><Text style={[s.roundText, item.id === round.id && s.activeRoundText]}>{item.name}</Text></Pressable>)}</ScrollView>
      <View style={s.roundHeader}><Text accessibilityRole="header" style={s.roundTitle}>{round.name}</Text><View style={s.arrows}>{[-1, 1].map(direction => {
        const index = section.rounds.indexOf(round), next = index + direction, disabled = next < 0 || next >= section.rounds.length;
        return <Pressable key={direction} disabled={disabled} accessibilityRole="button" accessibilityLabel={results ? direction < 0 ? 'Later round' : 'Earlier round' : direction < 0 ? 'Previous round' : 'Next round'} onPress={() => setRoundId(section.rounds[next].id)} style={[s.arrow, disabled && { opacity: .3 }]}><Ionicons name={direction < 0 ? 'chevron-back' : 'chevron-forward'} size={19} color={b.accent} /></Pressable>;
      })}</View></View>
      </>}
      {!!pending.length && <Pressable accessibilityRole="button" accessibilityState={{ expanded: showPending }} onPress={() => setShowPending(value => !value)} style={{ padding: 16, backgroundColor: b.panel, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}><Ionicons name={showPending ? 'chevron-up' : 'chevron-down'} size={18} color={b.accent} /><Text style={{ flex: 1, color: b.accent, fontSize: 13, fontWeight: '700' }}>{pending.length} {pending.length === 1 ? 'match awaiting players' : 'matches awaiting players'}</Text></Pressable>}
      <View style={{ gap: 12 }}>{displayed.slice(0, visible).map(item => <TournamentDrawMatch key={item.id} match={item} roundLabel={round.name} highlighted={item.id === focusMatch} onPlayerOpen={onPlayerOpen} />)}</View>
      {displayed.length > visible && <Pressable accessibilityRole="button" onPress={() => setVisible(n => n + 24)} style={s.retry}><Text style={s.retryText}>Show more matches</Text></Pressable>}
    </>}
  </View>;
}
export function TournamentResultPoints({ eventId, divisionId, refreshKey }: { eventId: number; divisionId?: string; refreshKey: number }) {
  const [points, setPoints] = useState<{ division: string; points: number; round: string }[]>([]);
  useEffect(() => {
    let active = true;
    setPoints([]);
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('get_tournament_notification_points', { p_event: eventId, p_division: divisionId ?? null });
        if (active && !error) setPoints(data || []);
      } catch { /* The match results remain available when personal points cannot load. */ }
    })();
    return () => { active = false; };
  }, [eventId, divisionId, refreshKey]);
  return <>{points.map(award => <View key={award.division} style={s.points}><Text style={s.sectionTitle}>Your points · {award.division}</Text><Text style={s.retryText}>{award.points} points · {award.round.replaceAll('_', ' ')}</Text></View>)}</>;
}

function DrawViewer({ eventName, sections, matchId, openAtFirstMatch, busy, error, saving, saveError, chooser, onClose, onSave, onRetry }: {
  eventName: string; sections: DrawSection[]; matchId?: string; openAtFirstMatch: boolean; busy: boolean; error: string; saving: boolean; saveError: string;
  chooser: ReactNode; onClose: () => void; onSave: () => void; onRetry: () => void;
}) {
  const [selectedSection, setSelectedSection] = useState('');
  const [selectedMatch, setSelectedMatch] = useState<{ match: DrawMatch; round: DrawRound } | null>(null);
  const section = sections.find(item => item.id === selectedSection) ??
    sections.find(item => item.rounds.some(round => round.matches.some(match => match.id === matchId))) ?? sections[0];
  // Published 4M draws open at a readable card scale. Only a personal link
  // gets a highlight. Fit full draw still shows the entire bracket.
  const focusId = matchId && section?.rounds.some(round => round.matches.some(m => m.id === matchId))
    ? matchId : openAtFirstMatch ? section?.rounds[0]?.matches[0]?.id : undefined;
  const cannotSave = busy || saving || !!error || !sections.length;
  return <SafeAreaView accessibilityViewIsModal style={s.viewer}>
    <View style={s.viewerHeader}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close full draw" onPress={onClose} style={s.arrow}>
        <Ionicons name="close" size={24} color={b.premium} />
      </Pressable>
      <Text accessibilityRole="header" style={s.viewerTitle}>Tournament draw</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Save full draw as PDF"
        accessibilityState={{ disabled: cannotSave, busy: saving }}
        disabled={cannotSave} onPress={onSave} style={s.viewerAction}>
        <View style={[s.pdfBadge, cannotSave && !saving && s.pdfUnavailable]}>
          {saving ? <ActivityIndicator size="small" color={b.accent} /> : <Ionicons name="download-outline" size={16} color={b.accent} />}
          <Text style={s.viewerActionText}>PDF</Text>
        </View>
      </Pressable>
    </View>
    <Text style={s.viewerEventName}>{eventName}</Text>
    {chooser}
    {!!saveError && <Text accessibilityRole="alert" style={s.emptyCopy}>{saveError}</Text>}
    {!!error && <Pressable accessibilityRole="button" onPress={onRetry} style={s.retry}>
      <Text accessibilityRole="alert" style={s.emptyCopy}>{error}</Text>
      <Text style={s.retryText}>Retry</Text>
    </Pressable>}
    {sections.length > 1 && <View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips}>
        {sections.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected: item.id === section?.id }}
          onPress={() => { setSelectedMatch(null); setSelectedSection(item.id); }} style={[s.chip, item.id === section?.id && s.selectedChip]}>
          <Text style={[s.chipText, item.id === section?.id && s.selectedChipText]}>{item.name}</Text>
        </Pressable>)}
      </ScrollView>
    </View>}
    <View style={{ flex: 1 }}>
      {busy && !section ? <ActivityIndicator accessibilityLabel="Loading tournament draw" color={loadingBlue} /> :
        !error && (section?.kind === 'knockout' ? <ZoomableDraw key={section.id} section={section} matchId={focusId}
          renderMatch={match => <TournamentDrawMatch match={match} highlighted={match.id === matchId} linkPlayers={false} />}
          onMatch={(match, round) => setSelectedMatch({ match, round })} /> :
          <ScrollView><TournamentDrawBoard sections={section ? [section] : []} matchId={matchId} onPlayerOpen={onClose} /></ScrollView>)}
      {selectedMatch && section && <View style={s.matchOverlay}>
        <Pressable accessibilityRole="button" onPress={() => setSelectedMatch(null)} style={s.retry}>
          <Text style={s.retryText}>Back to bracket</Text>
        </Pressable>
        <ScrollView>
          <TournamentDrawMatch match={selectedMatch.match} roundLabel={selectedMatch.round.name} onPlayerOpen={onClose} />
        </ScrollView>
      </View>}
    </View>
  </SafeAreaView>;
}

export function TournamentDraw({ event, source, directory, results = false, divisionId, choiceId, matchId, refreshKey }: { event: EventDetail; source: EventDrawStatus['source']; directory: RankedPlayer[]; results?: boolean; divisionId?: string; choiceId?: string; matchId?: string; refreshKey: number }) {
  const [choices, setChoices] = useState<DrawChoice[]>([]), [selected, setSelected] = useState(''), [sections, setSections] = useState<DrawSection[]>([]);
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [retry, setRetry] = useState(0), [stale, setStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  useEffect(() => {
    setChoices([]); setSections([]); setSelected(''); setUpdatedAt(null);
  }, [event.id, source]);
  useEffect(() => {
    let active = true;
    setLoading(true); setError('');
    void fetchTournamentDrawChoices(event, source, matchId).then(list => { if (active) { setChoices(list); setSelected(previous => list.find(c => c.id === choiceId)?.id || list.find(c => c.classId === divisionId)?.id || (list.some(c => c.id === previous) ? previous : list[0]?.id || '')); if (!list.length) setLoading(false); } }).catch(() => { if (active) { setError('Draws could not load. Please try again.'); setLoading(false); } });
    return () => { active = false; };
  }, [event.id, source, divisionId, choiceId, matchId, refreshKey, retry]);
  const choice = choices.find(c => c.id === selected);
  const [viewerOpen, setViewerOpen] = useState(false);
  // Home and push links go straight to the full published draw. A refresh
  // must not reopen a viewer the player has already dismissed.
  const openedMatch = useRef<string | null>(null);
  const target = source === 'native' && !results && matchId ? matchId : null;
  useEffect(() => {
    if (!target) { openedMatch.current = null; return; }
    if (openedMatch.current === target || loading || error) return;
    if (!sections.some(section => section.rounds.some(round => round.matches.some(m => m.id === target)))) return;
    openedMatch.current = target;
    setViewerOpen(true);
  }, [target, sections, loading, error]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const reload = () => setRetry(n => n + 1);
  const closeViewer = () => setViewerOpen(false);
  const select = (next: DrawChoice) => {
    if (next.id === selected) return;
    setSelected(next.id);
    setSections([]);
    setUpdatedAt(null);
    setError('');
    setSaveError('');
    setLoading(true);
  };
  const divisionPicker = <DivisionPicker choices={choices} choice={choice} onSelect={select} disabled={saving} />;

  async function saveDraw() {
    if (!choice || !sections.length || saving || loading || error) return;
    setSaveError('');
    setSaving(true);
    try {
      const division = choice.divisionName || choice.name;
      const [logo, stages] = await Promise.all([
        read4mPdfLogo(),
        Promise.all(choices.filter(item => item.classId === choice.classId).map(async item => ({
          name: item.name,
          publishedAt: item.publishedAt,
          sections: item.id === choice.id ? sections : (await fetchTournamentDraw(event, source, item, directory)).sections,
        }))),
      ]);
      const eventName = event.event_name || 'Tournament';
      const { html, width, height } = tournamentDrawPdf(eventName, division, stages, logo);
      await exportEventPdf(html, `${eventName} ${division}`, 'draw', { width, height });
    } catch {
      setSaveError('Couldn’t save the full draw. Try again.');
    } finally {
      setSaving(false);
    }
  }
  const load = useCallback(() => {
    if (!choice) return () => {};
    let active = true;
    setLoading(true); setError('');
    void fetchTournamentDraw(event, source, choice, directory).then(data => { if (active) { setSections(data.sections); setUpdatedAt(data.updatedAt); setStale(data.stale); } }).catch(() => { if (active) setError('This draw could not load. Please try again.'); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [event.id, source, choice, directory]);
  useEffect(load, [load]);
  useEffect(() => {
    const listener = AppState.addEventListener('change', state => { if (state === 'active') setRetry(n => n + 1); });
    const timer = setInterval(() => { if (AppState.currentState === 'active') setRetry(n => n + 1); }, 60000);
    return () => { listener.remove(); clearInterval(timer); };
  }, []);
  return <View style={{ gap: 16 }}>
    {source === 'native' && results && <TournamentResultPoints eventId={event.id} divisionId={divisionId} refreshKey={refreshKey} />}
    <View style={s.heading}><Ionicons name={results ? 'trophy-outline' : 'git-branch-outline'} size={22} color={b.accent} /><Text accessibilityRole="header" style={s.headingText}>{results ? 'Tournament results' : 'Tournament draws'}</Text><Pressable disabled={loading} accessibilityRole="button" accessibilityLabel="Refresh tournament draws" onPress={() => setRetry(n => n + 1)} style={s.arrow}>{loading ? <ActivityIndicator color={loadingBlue} /> : <Ionicons name="refresh-outline" size={20} color={b.accent} />}</Pressable></View>
    {divisionPicker}
    {!results && !!choices.length && <Pressable accessibilityRole="button" onPress={() => setViewerOpen(true)} style={s.openViewer}>
      <Ionicons name="expand-outline" size={19} color={b.accent} />
      <Text style={s.retryText}>Open full draw</Text>
    </Pressable>}
    {viewerOpen && <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={closeViewer}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <SafeAreaProvider>
          <DrawViewer openAtFirstMatch={source === 'native'} key={selected + ':' + (matchId || '')} eventName={event.event_name || 'Tournament'} sections={sections} matchId={matchId}
            busy={loading} error={error} chooser={divisionPicker} saving={saving} saveError={saveError}
            onClose={closeViewer} onSave={() => void saveDraw()} onRetry={reload} />
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </Modal>}
    {!!error && <View style={s.error}><Text accessibilityRole="alert" style={s.emptyCopy}>{error}</Text><Pressable accessibilityRole="button" onPress={() => setRetry(n => n + 1)} style={s.retry}><Text style={s.retryText}>Retry</Text></Pressable></View>}
    {loading && !sections.length ? <ActivityIndicator accessibilityLabel="Loading tournament draw" color={loadingBlue} style={{ paddingVertical: 40 }} /> : !error && <TournamentDrawBoard key={choice?.id} sections={sections} results={results} matchId={matchId} />}
    {!loading && !!updatedAt && <Text style={s.updated}>{stale ? 'Showing last available draw · ' : 'Updated '}{new Intl.DateTimeFormat('en-ZA', { timeZone: 'Africa/Johannesburg', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(updatedAt))} SAST</Text>}
  </View>;
}
const s = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'center', gap: 9 }, headingText: { flex: 1, fontSize: 20, fontWeight: '800', color: b.premium, letterSpacing: -.4 },
  chips: { gap: 8, paddingVertical: 2 },
  openViewer: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 12, backgroundColor: b.panel },
  viewer: { flex: 1, minHeight: 0, gap: 8, paddingTop: 4, paddingHorizontal: 14, backgroundColor: b.page },
  viewerHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  viewerTitle: { flex: 1, color: b.premium, fontSize: 19, fontWeight: '800', letterSpacing: -.4 },
  viewerEventName: { color: b.muted, fontSize: 13, lineHeight: 18, paddingHorizontal: 2 },
  viewerAction: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  pdfBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 7, backgroundColor: b.panel, borderRadius: 9 },
  pdfUnavailable: { opacity: .5 },
  viewerActionText: { color: b.accent, fontSize: 12, fontWeight: '700' },
  matchOverlay: { ...StyleSheet.absoluteFill, gap: 10, backgroundColor: b.page },

  board: { gap: 14 }, sectionHeader: { flexDirection: 'row', alignItems: 'baseline', gap: 8 }, sectionTitle: { flex: 1, fontSize: 18, fontWeight: '700', color: b.premium }, matchCount: { fontSize: 12, color: b.muted },
  chip: { minHeight: 44, paddingHorizontal: 13, justifyContent: 'center', borderRadius: 22, backgroundColor: b.surface }, selectedChip: { backgroundColor: '#E7EDFF' }, chipText: { color: b.muted, fontWeight: '600', fontSize: 12 }, selectedChipText: { color: BLUE },
  roundChip: { minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' }, activeRound: { borderBottomColor: BLUE }, roundText: { color: b.muted, fontSize: 13, fontWeight: '600' }, activeRoundText: { color: BLUE },
  roundHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 }, roundTitle: { flex: 1, fontSize: 15, color: b.premium, fontWeight: '700' }, arrows: { flexDirection: 'row', gap: 6 }, arrow: { width: 44, height: 44, borderRadius: 22, backgroundColor: b.surface, alignItems: 'center', justifyContent: 'center' },
  match: { borderRadius: 18, borderWidth: 1, borderColor: b.edge, backgroundColor: '#FFF', padding: 15, gap: 10 }, highlighted: { borderColor: BLUE, borderWidth: 2 },
  matchRound: { color: b.premium, fontSize: 14, fontWeight: '700' },
  matchHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, status: { fontSize: 10, color: BLUE, fontWeight: '800', letterSpacing: 1 }, final: { color: b.accent }, summary: { color: b.faint, fontSize: 9, fontWeight: '600' },
  team: { padding: 10, gap: 10, borderRadius: 12 }, winner: { backgroundColor: b.premium },
  teamHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 }, teamLabel: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5 }, teamLabelText: { color: b.faint, fontSize: 9, fontWeight: '700', letterSpacing: .8 }, winnerLabel: { color: b.padel, fontSize: 10, fontWeight: '800' },
  teamRow: { flexDirection: 'row', gap: 6, alignItems: 'center' }, setLabel: { width: 22, textAlign: 'center', color: b.faint, fontSize: 9 }, winnerSetLabel: { color: '#B8C7BD' }, winningName: { color: '#FFFFFF', fontWeight: '800' }, winnerScore: { color: b.padel, fontSize: 23, fontWeight: '900' },
  people: { flex: 1, gap: 7 }, person: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 8 }, portrait: { width: 34, height: 34, borderRadius: 10 }, initialsBox: { backgroundColor: b.surface, alignItems: 'center', justifyContent: 'center' }, initials: { color: b.muted, fontWeight: '700', fontSize: 11 }, playerName: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: '600', color: b.premium },
  pending: { color: b.faint, fontSize: 13, paddingVertical: 13 }, seed: { color: b.faint, fontSize: 10 }, scores: { flexDirection: 'row', gap: 6 }, score: { width: 22, textAlign: 'center', fontSize: 18, fontWeight: '700', color: b.muted, fontVariant: ['tabular-nums'] }, winningScore: { color: b.accent, fontWeight: '800' }, divider: { height: 1, backgroundColor: b.edge, marginBottom: 10 },
  matchFooter: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 4 }, when: { flex: 1, color: b.muted, fontSize: 11, lineHeight: 16 }, courtRow: { flexDirection: 'row', alignItems: 'center', gap: 6 }, court: { flex: 1, color: b.muted, fontSize: 11 },
  groupTabs: { flexDirection: 'row', gap: 8, borderBottomWidth: 1, borderBottomColor: b.edge },
  standings: { backgroundColor: '#FFF', borderRadius: 16, borderWidth: 1, borderColor: b.edge, overflow: 'hidden', paddingBottom: 12 },
  standingHeader: { flexDirection: 'row', alignItems: 'center', padding: 12, backgroundColor: b.surface },
  columnLabel: { flex: 1, color: b.premium, fontSize: 14, fontWeight: '700' },
  tableNumber: { color: b.muted, fontSize: 13, minWidth: 28, textAlign: 'center', fontVariant: ['tabular-nums'] },
  tableLabel: { fontSize: 12, fontWeight: '700' },
  standingRow: { flexDirection: 'row', alignItems: 'center', padding: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: b.edge },
  standingTeam: { flex: 1, gap: 3, paddingRight: 4 },
  standingName: { color: b.premium, fontSize: 13, lineHeight: 18, fontWeight: '600' },
  position: { color: b.accent, minWidth: 22, fontSize: 13, fontWeight: '700' },
  standingNote: { color: b.muted, fontSize: 12, lineHeight: 17, marginHorizontal: 12, marginTop: 8 },
  points: { padding: 16, gap: 8, borderRadius: 16, backgroundColor: b.elevated },
  empty: { padding: 24, paddingVertical: 40, alignItems: 'center', gap: 12, backgroundColor: '#FFF', borderRadius: 18, borderWidth: 1, borderColor: b.edge }, emptyTitle: { fontSize: 17, fontWeight: '700', color: b.premium }, emptyCopy: { fontSize: 14, lineHeight: 21, color: b.muted, textAlign: 'center' }, error: { padding: 20, gap: 10 }, retry: { minHeight: 44, justifyContent: 'center', alignItems: 'center' }, retryText: { color: b.accent, fontSize: 14, fontWeight: '700' }, updated: { color: b.faint, fontSize: 11, textAlign: 'right' },
});
