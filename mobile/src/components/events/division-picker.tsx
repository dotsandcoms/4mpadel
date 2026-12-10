import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { lightBrand as b } from '@/theme/tokens';

type DivisionOption = { id: string; name: string };

export function DivisionPicker<T extends DivisionOption>({ choices, choice, onSelect, disabled }: {
  choices: T[]; choice?: T; onSelect: (choice: T) => void; disabled?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!choices.length) return null;
  const canExpand = !disabled && choices.length > 1;
  const optionsVisible = expanded && canExpand;
  return <View style={s.selector}>
    <Text style={s.selectorLabel}>Division</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={`Division, ${choice?.name || 'select division'}`}
      accessibilityState={{ expanded: optionsVisible, disabled: !canExpand }}
      disabled={!canExpand} onPress={() => setExpanded(value => !value)} style={s.selectorButton}>
      <Text style={s.selectorValue}>{choice?.name || 'Select division'}</Text>
      {choices.length > 1 && <Ionicons name={optionsVisible ? 'chevron-up' : 'chevron-down'} size={19} color={b.accent} accessible={false} />}
    </Pressable>
    {optionsVisible && <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={s.selectorOptions}>
      {choices.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected: item.id === choice?.id }}
        onPress={() => { setExpanded(false); onSelect(item); }} style={s.selectorOption}>
        <Text style={s.selectorValue}>{item.name}</Text>
        {item.id === choice?.id && <Ionicons name="checkmark" color={b.accent} size={20} accessible={false} />}
      </Pressable>)}
    </ScrollView>}
  </View>;
}

const s = StyleSheet.create({
  selector: { gap: 5 },
  selectorLabel: { color: b.muted, fontSize: 13, fontWeight: '700' },
  selectorButton: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: b.edge, backgroundColor: b.elevated },
  selectorValue: { flex: 1, color: b.premium, fontSize: 14, fontWeight: '700' },
  selectorOptions: { maxHeight: 214, borderRadius: 12, borderWidth: 1, borderColor: b.edge, backgroundColor: b.elevated },
  selectorOption: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: b.edge },
});
