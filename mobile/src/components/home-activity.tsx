import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useState } from 'react';
import { feedTime } from '@/lib/following-feed';
import type { HomeUpdate, HomeUpdateCard } from '@/lib/home-activity';
import { lightBrand as b } from '@/theme/tokens';

const icons = {
  result: 'trophy-outline',
  draw: 'git-branch-outline',
  schedule: 'time-outline',
  entries: 'calendar-outline',
  'match-change': 'alert-circle-outline',
} as const;

const resultCount = (count: number, fresh = false) => `${count} ${fresh ? 'new ' : ''}${count === 1 ? 'result' : 'results'}`;

export function HomeActivityCards({ cards, now, onOpen }: { cards: HomeUpdateCard[]; now: number; onOpen: (update: HomeUpdate) => void }) {
  return <View style={s.stack}>{cards.map(card => <ActivityCard key={card.key} card={card} now={now} onOpen={onOpen} />)}</View>;
}

function ActivityCard({ card, now, onOpen }: { card: HomeUpdateCard; now: number; onOpen: (update: HomeUpdate) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [first] = card.updates;
  const grouped = card.updates.length > 1;
  const count = card.newCount;
  const title = grouped && first.event ? first.event : first.title;
  const detail = grouped ? (count ? resultCount(count, true) : resultCount(card.updates.length)) : first.detail;
  return <View style={s.card}>
    <Pressable accessibilityRole="button" accessibilityState={grouped ? { expanded } : undefined}
      accessibilityLabel={[title, detail, first.reason].filter(Boolean).join(', ')}
      onPress={() => grouped ? setExpanded(value => !value) : onOpen(first)} style={s.row}>
      <View style={[s.icon, first.premier && s.premier]}>
        {first.photo ? <Image source={{ uri: first.photo }} style={StyleSheet.absoluteFill} contentFit="cover" cachePolicy="memory-disk" />
          : <Ionicons name={icons[first.kind]} size={18} color={first.premier ? '#544275' : b.accent} />}
      </View>
      <View style={s.copy}>
        <Text numberOfLines={2} style={s.reason}>{first.reason} · {feedTime(new Date(first.at).toISOString(), now)}</Text>
        <Text numberOfLines={2} style={s.title}>{title}</Text>
        {!!detail && <Text numberOfLines={1} style={s.detail}>{detail}</Text>}
      </View>
      <Ionicons name={grouped ? (expanded ? 'chevron-up' : 'chevron-down') : 'chevron-forward'} size={16} color={b.muted} />
    </Pressable>
    {grouped && expanded && <View style={s.results}>
      {card.updates.map((update, index) => <View key={update.id}>
        {count > 0 && index === count && <Text style={s.earlier}>Earlier results</Text>}
        <Pressable accessibilityRole="button" accessibilityLabel={[update.title, update.detail].filter(Boolean).join(', ')}
          onPress={() => onOpen(update)} style={s.result}>
          <View style={s.copy}><Text numberOfLines={2} style={s.title}>{update.title}</Text>
            <Text numberOfLines={1} style={s.detail}>{update.detail}</Text></View>
          <Ionicons name="chevron-forward" size={16} color={b.muted} />
        </Pressable>
      </View>)}
    </View>}
  </View>;
}

export function HomeMatchCard({ label, title, detail, players, changed, onOpen }: {
  label: string; title: string; detail: string; players?: string; changed?: boolean; onOpen: () => void;
}) {
  const color = changed ? '#75470A' : '#FFFFFF';
  return <Pressable accessibilityRole="button" accessibilityLabel={[label, title, detail, players].filter(Boolean).join(', ')} onPress={onOpen}
    style={[s.row, s.match, changed && s.changed]}>
    <Ionicons name={changed ? 'alert-circle-outline' : 'calendar-outline'} size={22} color={color} />
    <View style={s.copy}>
      <Text style={[s.reason, { color }]}>{label}</Text>
      <Text numberOfLines={players ? undefined : 1} style={[s.title, { color }]}>{title}</Text>
      <Text style={[s.detail, { color }]}>{detail}</Text>
      {!!players && <Text style={[s.detail, { color, marginTop: 4, fontWeight: '600' }]}>{players}</Text>}
    </View>
    <Ionicons name="chevron-forward" size={16} color={color} />
  </Pressable>;
}

const s = StyleSheet.create({
  stack: { gap: 8 },
  card: { backgroundColor: b.elevated, borderColor: b.edge, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14 },
  row: { minHeight: 68, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 11, paddingVertical: 9, gap: 10 },
  icon: { width: 34, height: 38, borderRadius: 8, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: b.surface },
  premier: { backgroundColor: '#EDE7F6' },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  reason: { fontSize: 11, lineHeight: 14, color: b.muted, fontWeight: '700' },
  title: { fontSize: 14, lineHeight: 19, color: b.premium, fontWeight: '700' },
  detail: { fontSize: 12, lineHeight: 16, color: b.muted },
  results: { paddingHorizontal: 12, paddingBottom: 4 },
  result: { minHeight: 48, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: b.edge },
  earlier: { fontSize: 12, fontWeight: '700', color: b.muted, marginTop: 8, marginBottom: 4 },
  match: { backgroundColor: '#183B56', borderRadius: 14, marginBottom: 10 },
  changed: { backgroundColor: '#FFF1D4' },
});
