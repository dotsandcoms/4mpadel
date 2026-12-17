import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import type { DrawMatch, DrawRound, DrawSection, DrawTeam } from '@/lib/tournament-draw';
import { lightBrand as b } from '@/theme/tokens';

const headingHeight = 34;
const cardWidth = 322;
const cardGap = 20;
const gutter = 28;
const names = (team: DrawTeam) => team.players.map(player => player.name).join(' / ') || team.placeholder || 'To be confirmed';

export type MatchFrame = { left: number; top: number; width: number; height: number };

export function TournamentBracket({ section, renderMatch, onMatch, onLayout, matchId, onMatchLayout }: {
  matchId?: string;
  onMatchLayout?: (frame: MatchFrame) => void;
  section: DrawSection;
  renderMatch: (match: DrawMatch) => ReactNode;
  onMatch: (match: DrawMatch, round: DrawRound) => void;
  onLayout?: (event: LayoutChangeEvent) => void;
}) {
  const [heights, setHeights] = useState<Record<string, number>>({});
  const slots = Math.max(1, ...section.rounds.map(round => round.matches.length));
  const cardHeight = Math.max(300, ...Object.values(heights));
  const height = slots * (cardHeight + cardGap) - cardGap;
  const slotCenter = (index: number, total: number) => (index + .5) * (height + cardGap) / total - cardGap / 2;
  const matchHeight = (round: DrawRound, match: DrawMatch) => heights[`${round.id}:${match.id}`] ?? cardHeight;
  // Align the first visible match with the round headings when its card is shorter than the slot.
  const roundStarts = section.rounds.filter(round => round.matches.length).map(round =>
    slotCenter(0, round.matches.length) - matchHeight(round, round.matches[0]) / 2);
  const leadingSpace = roundStarts.length ? Math.min(...roundStarts) : 0;
  const center = (index: number, total: number) => slotCenter(index, total) - leadingSpace;
  const width = section.rounds.length * cardWidth + Math.max(0, section.rounds.length - 1) * gutter;

  return <View onLayout={onLayout} style={{ width, flexDirection: 'row', columnGap: gutter }}>
    {section.rounds.map((round, column) => <View key={round.id} style={{ width: cardWidth }}>
      <Text accessibilityRole="header" numberOfLines={1} style={s.round}>{round.name}</Text>
      <View style={{ height: height - leadingSpace }}>{round.matches.map((match, index) => {
        const key = `${round.id}:${match.id}`;
        const next = section.rounds[column + 1];
        const linked = next && next.matches.length * 2 === round.matches.length && next.matches[0]?.round > match.round;
        const middle = center(index, round.matches.length);
        const target = linked ? center(Math.floor(index / 2), next.matches.length) : middle;
        return <View key={match.id}>
          {linked && <View pointerEvents="none" style={{ position: 'absolute', left: cardWidth, width: gutter, height }}>
            <View style={[s.connector, { left: 0, top: middle, width: gutter / 2, borderTopWidth: 1 }]} />
            <View style={[s.connector, { left: gutter / 2, top: Math.min(middle, target), height: Math.abs(target - middle), borderLeftWidth: 1 }]} />
            <View style={[s.connector, { left: gutter / 2, top: target, width: gutter / 2, borderTopWidth: 1 }]} />
          </View>}
          <Pressable accessibilityRole="button" accessibilityLabel={`${round.name}. ${names(match.one)} versus ${names(match.two)}. ${match.status}. View full match details.`}
            onPress={() => onMatch(match, round)}
            onLayout={({ nativeEvent }) => {
              const measured = Math.ceil(nativeEvent.layout.height);
              if (match.id === matchId) {
                onMatchLayout?.({ left: column * (cardWidth + gutter), top: nativeEvent.layout.y, width: cardWidth, height: measured + headingHeight });
              }
              setHeights(previous => previous[key] === measured ? previous : { ...previous, [key]: measured });
            }}
            style={{ position: 'absolute', top: middle - matchHeight(round, match) / 2, width: cardWidth }}>
            {renderMatch(match)}
          </Pressable>
        </View>;
      })}</View>
    </View>)}
  </View>;
}

const s = StyleSheet.create({
  round: { minHeight: headingHeight, color: b.premium, fontWeight: '700', fontSize: 14, paddingBottom: 12 },
  connector: { position: 'absolute', borderColor: '#9BACB7' },
});
