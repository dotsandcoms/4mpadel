import { useEffect, useMemo, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { clubLocation, fetchClubs, suggestVenueClubs, type Club } from '@/lib/clubs';
import { lightBrand as b } from '@/theme/tokens';
import { Field } from './fields';

export function VenueField({ value, selected, onChange, onSelect }: {
  value: string; selected: boolean; onChange: (value: string) => void; onSelect: (club: Club) => void;
}) {
  const [directory, setDirectory] = useState<Club[] | null>(null);
  const [active, setActive] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetchClubs(controller.signal).then(clubs => {
      if (!controller.signal.aborted) setDirectory(clubs);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);

  const visible = active && !selected && Boolean(value.trim());
  const suggestions = useMemo(() => visible && directory ? suggestVenueClubs(directory, value).slice(0, 5) : [],
    [directory, value, visible]);

  return <View style={styles.field}>
    <Field label="Venue" value={value} onChangeText={text => { setActive(true); onChange(text); }}
      placeholder="Start typing a club name" autoCorrect={false} spellCheck={false} maxLength={180}
      onFocus={() => setActive(true)} onBlur={() => setActive(false)} />
    {visible && (suggestions.length > 0 ? <View style={styles.options}>
      {suggestions.map((club, index) => {
        const location = clubLocation(club);
        return <Pressable key={club.id} accessibilityRole="button" accessibilityLabel={club.name + ', ' + location}
          style={[styles.option, index > 0 && styles.divider]} onPress={() => {
            setActive(false);
            onSelect(club);
            Keyboard.dismiss();
          }}>
          <Text style={styles.name}>{club.name}</Text>
          <Text style={styles.detail}>{location}</Text>
        </Pressable>;
      })}
    </View> : <Text accessibilityLiveRegion="polite" style={styles.detail}>
      {failed ? 'Club suggestions couldn’t load. You can still enter a venue.' :
        directory ? 'No clubs found. You can use the venue you entered.' : 'Loading clubs…'}
    </Text>)}
  </View>;
}

const styles = StyleSheet.create({
  field: { gap: 5 },
  options: { borderWidth: 1, borderColor: b.edge, borderRadius: 12, backgroundColor: b.elevated },
  option: { paddingHorizontal: 13, paddingVertical: 8, minHeight: 48, justifyContent: 'center', gap: 2 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: b.edge },
  name: { color: b.premium, fontSize: 15, fontWeight: '600' },
  detail: { color: b.muted, fontSize: 13, lineHeight: 18 },
});
