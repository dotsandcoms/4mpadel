import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { EventArtwork } from '@/components/event-artwork';
import { HomeAction } from '@/components/home-action';
import { TourTarget, ContextualTip } from '@/components/guided-tour';
import { type EventDetail } from '@/lib/events';
import { localDay } from '@/lib/event-rules';
import { quickEventSapaPoints } from '@/lib/quick-event-points';
import { formatEventRange } from '@/lib/home';
import { lightSapaTone, sapaLabel } from '@/theme/sapa';
import { lightBrand as b } from '@/theme/tokens';
import { EventNotificationBell } from './follow-tournament';
import { SapaProTourBadge } from './sapa-pro-tour-badge';

/** The poster opens the event; alerts and the personal schedule remain separate actions. */
export function CalendarEventCard({ event, saved, saving = false, onPress, onSave, tour = false, onTourReveal }: {
  event: EventDetail; saved: boolean; saving?: boolean; onPress: () => void; onSave: () => void; tour?: boolean; onTourReveal?: () => void;
}) {
  const tone = lightSapaTone(event.sapa_status);
  const tier = sapaLabel(event.sapa_status);
  const points = quickEventSapaPoints(event);
  const pointsLabel = points == null ? null : `${points.toLocaleString('en-ZA')} points`;
  const date = event.event_dates || formatEventRange(event.start_date, event.end_date);
  const today = localDay(new Date());
  const onNow = event.sapa_rules_status !== 'pending' && event.event_status !== 'cancelled' && !!event.start_date && event.start_date.slice(0, 10) <= today && (event.end_date || event.start_date).slice(0, 10) >= today;
  return <View style={s.card}>
    <TourTarget id="eventCard.details" enabled={tour} onActivate={onPress} onReveal={onTourReveal}><Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={[`${event.event_name}, ${date}`, event.is_sapa_pro_tour && 'SAPA Pro Tour', tier && `SAPA ${tier}`, pointsLabel, event.sapa_rules_status === 'pending' ? 'Awaiting organiser confirmation.' : 'View event and entry options.'].filter(Boolean).join('. ')}
      android_ripple={{ color: b.surface }} style={s.main}>
      <EventArtwork posterUri={event.poster_image_url} uri={event.image || event.custom_image_url || event.image_url}
        event={event} style={s.poster} />
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <View style={s.metadata}>
          {event.is_sapa_pro_tour && <SapaProTourBadge />}
          {!!tier && <Text style={[s.tier, { color: tone.text, backgroundColor: tone.bg }]}>{tier === 'FIP event' ? 'FIP' : tier}</Text>}
          {!!tier && !event.is_sapa_pro_tour && <Text style={s.meta}>SAPA</Text>}
          {!!pointsLabel && <Text style={s.meta}>{pointsLabel}</Text>}
          {onNow && <Text style={s.live}>On now</Text>}
          {event.sapa_rules_status === 'pending' && <Text style={[s.meta, { color: '#87520B' }]}>Awaiting organiser confirmation</Text>}
          {event.event_status === 'cancelled' && <Text style={[s.meta, { color: b.danger }]}>Cancelled</Text>}
          {event.registration_access === 'code' && <Text style={[s.meta, { color: '#87520B' }]}>Code required</Text>}
        </View>
        <Text style={s.name}>{event.event_name}</Text>
        <Text style={s.date}>{date}</Text>
        <Text style={s.location}>{[event.venue, event.city].filter(Boolean).join(' · ')}</Text>
      </View>
      <Ionicons name="chevron-forward" size={16} color={b.faint} style={{ alignSelf: 'center' }} accessible={false} />
    </Pressable></TourTarget>
    {tour && <ContextualTip chapter="eventCard" label="Show me this event card" replayLabel="Event card tips" style={{ marginHorizontal: 12, marginBottom: 8 }} />}
    <View style={s.footer}>
      <View style={s.entries}><Ionicons name="people-outline" size={16} color={b.muted} accessible={false} />
        <Text style={s.meta}>{event.registered_players == null ? 'View event details' : `${event.registered_players.toLocaleString('en-ZA')} players entered`}</Text>
      </View>
      <TourTarget id="eventCard.bell" enabled={tour} onReveal={onTourReveal}><EventNotificationBell eventId={event.id} eventName={event.event_name || 'Tournament'} /></TourTarget>
      <TourTarget id="eventCard.save" enabled={tour} onReveal={onTourReveal}><HomeAction label={saving ? 'Saving…' : saved ? 'Scheduled' : 'Save event'} compact size="small" disabled={saving}
        kind={saved ? 'primary' : 'link'} icon={saved ? 'scheduleCheck' : 'scheduleAdd'}
        accessibilityLabel={`${saved ? 'Remove from' : 'Add to'} My schedule: ${event.event_name}${saving ? ', saving' : ''}`}
        onPress={onSave} /></TourTarget>
    </View>
  </View>;
}

const s = StyleSheet.create({
  card: { marginHorizontal: 16, marginBottom: 8, borderRadius: 16, backgroundColor: b.elevated, borderColor: b.edge, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  main: { flexDirection: 'row', gap: 10, padding: 12, alignItems: 'flex-start' },
  poster: { width: 60, height: 84, borderRadius: 6 },
  metadata: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
  tier: { fontSize: 10, lineHeight: 14, fontWeight: '500', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4 },
  meta: { color: b.muted, fontSize: 11, lineHeight: 16 },
  live: { color: b.danger, fontSize: 12, lineHeight: 18, fontWeight: '600' },
  name: { color: b.premium, fontSize: 15, lineHeight: 20, fontWeight: '600' },
  date: { color: b.accent, fontSize: 11, lineHeight: 16, fontWeight: '500', fontVariant: ['tabular-nums'] },
  location: { color: b.muted, fontSize: 11, lineHeight: 16 },
  footer: { paddingHorizontal: 10, paddingVertical: 2, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: b.edge, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 2 },
  entries: { flex: 1, minWidth: 96, paddingLeft: 2, flexDirection: 'row', alignItems: 'center', gap: 4 },
});
