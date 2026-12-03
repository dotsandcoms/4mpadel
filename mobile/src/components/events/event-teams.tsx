import { Image } from 'expo-image';
import { useState } from 'react';
import { useRouter } from 'expo-router';
import { View, Pressable } from 'react-native';
import { EventIcon, EventText as Text, useEventAccent } from './website-ui';
import { publicEventTopSeeds, type TeamDivision, type TeamPlayer } from '@/lib/event-teams';
import { PaymentStatus } from './payment-status';
import { paymentPresentation } from '@/lib/payment-presentation';
export function PlayerAvatar({ player, size = 56 }: { player: Pick<TeamPlayer, 'name' | 'image'>; size?: number }) {
  return <View accessibilityLabel={player.name} style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', backgroundColor: '#f3f4f6', borderWidth: 1, borderColor: '#e5e7eb', alignItems: 'center', justifyContent: 'center', boxShadow: '0px 1px 2px #00000015' }}>{player.image ? <Image source={{ uri: player.image }} style={{ width: size, height: size }} contentFit="cover" /> : <EventIcon name="person" color="#9ca3af" size={size / 2} />}</View>;
}
export function TeamDivisionCard({ group }: { group: TeamDivision }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const accent = useEventAccent();
  const free = group.division.entry_fee != null && Number(group.division.entry_fee) === 0;
  return <View style={{ backgroundColor: '#fff', borderRadius: 16, borderWidth: 1, borderColor: '#f3f4f6', overflow: 'hidden', boxShadow: '0px 1px 3px #00000015' }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={{ paddingHorizontal: 24, paddingVertical: 16, flexDirection: 'row', alignItems: 'center', gap: 10 }}><Text style={{ fontSize: 16, fontWeight: '400', color: '#0f172a', flex: 1 }}>{group.division.name}</Text><Text style={{ backgroundColor: accent, color: '#fff', borderRadius: 20, paddingHorizontal: 12, paddingVertical: 6, fontSize: 10 }}>{group.teams.length} TEAMS</Text><EventIcon name={open ? 'chevron.down' : 'chevron.right'} color="#9ca3af" size={12} /></Pressable>
    {open && (group.teams.length ? group.teams.map((team, index) => <View key={team.id} style={{ paddingHorizontal: 12, paddingVertical: 10, borderTopWidth: 1, borderColor: '#f3f4f6', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Text style={{ width: 24, color: '#0a0a0a', fontSize: 18, fontWeight: '400', textAlign: 'center' }}>{team.seed ?? (group.usesPublishedSeeding ? '—' : index + 1)}</Text>
      <View style={{ flexDirection: 'row', flex: 1, gap: 8 }}>{team.players.map(player => <Pressable key={player.name} accessibilityRole={player.id ? 'button' : undefined} accessibilityLabel={`${player.id ? `View ${player.name}'s profile` : player.name}. ${paymentPresentation(player.paymentStatus, null, free).label}. ${player.rankingLabel || 'SAPA Main points unavailable'}${player.points != null ? `, ${player.points} points` : ''}`} disabled={!player.id} onPress={() => player.id && router.push({ pathname: '/players/[id]', params: { id: player.id } })} style={{ flex: 1, maxWidth: 80, minHeight: 84, alignItems: 'center' }}><PlayerAvatar player={player} /><Text numberOfLines={1} style={{ color: player.id ? '#1e293b' : '#64748b', fontSize: 14, fontWeight: '400', marginTop: 6 }}>{player.name.split(' ')[0]}</Text>{player.points != null && <Text style={{ color: '#fff', fontSize: 10, fontWeight: '400', backgroundColor: accent, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2, marginTop: 4 }}>{player.points.toLocaleString('en-GB')}</Text>}<View style={{ marginTop: 6, alignItems: 'center', alignSelf: 'stretch' }}><PaymentStatus status={player.paymentStatus} compact free={free} /></View></Pressable>)}</View>
      {(!group.usesPublishedSeeding || team.seed != null || team.total != null) && <View style={{ borderLeftWidth: 1, borderColor: '#e5e7eb', paddingLeft: 10, alignItems: 'flex-end', gap: 4 }}>
        {team.seed != null && <Text style={{ backgroundColor: accent, color: '#fff', fontSize: 8, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12 }}>SEED {team.seed}</Text>}
        <Text style={{ color: '#94a3b8', fontSize: 9, letterSpacing: 0.6 }}>{group.usesPublishedSeeding ? 'SEEDING POINTS' : 'SAPA MAIN'}</Text>
        <Text style={{ color: '#1e293b', fontSize: 16, fontWeight: '400' }}>{team.total == null ? '—' : team.total.toLocaleString('en-GB')}</Text>
      </View>}
    </View>) : <Text style={{ padding: 30, color: '#9ca3af', textAlign: 'center' }}>No teams registered yet</Text>)}
  </View>;
}
export function TopSeedRows({ groups, gender, loading, failed }: { groups: TeamDivision[]; gender: string; loading?: boolean; failed?: boolean }) {
  const { teams, awaitingPublication } = publicEventTopSeeds(groups, gender);
  const message = loading ? 'Loading seeds…' : failed ? 'Could not load seeds. Pull down to retry.'
    : awaitingPublication ? 'Seeds appear when the draw is published.' : 'No seeded teams yet.';
  if (loading || failed || !teams.length) {
    return <Text accessibilityLiveRegion="polite" style={{ color: '#9ca3af', textAlign: 'center', fontSize: 12, paddingVertical: 16 }}>{message}</Text>;
  }
  return teams.map((team, index) => <View key={team.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 }}>
    <Text style={{ width: 16, color: '#eab308', fontSize: 12, fontWeight: '400' }}>{team.seed ?? index + 1}</Text>
    <View style={{ flex: 1 }}>
      <Text style={{ color: '#111827', fontSize: 14 }}>{team.name}</Text>
      {team.points != null && <Text style={{ color: '#64748b', fontSize: 13, marginTop: 2 }}>{team.points.toLocaleString('en-GB')} pts</Text>}
      {team.edition && <Text style={{ color: '#64748b', fontSize: 12, marginTop: 2 }}>SAPA Main edition {team.edition.edition}</Text>}
    </View>
    <Text style={{ fontSize: 20 }}>🇿🇦</Text>
  </View>);
}
