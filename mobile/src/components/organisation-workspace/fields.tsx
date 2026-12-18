import DateTimePicker from '@expo/ui/community/datetime-picker';
import { Ionicons } from '@expo/vector-icons';
import { useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { eventDateLabel } from '@/lib/organisation-event-builder';
import { lightBrand as b } from '@/theme/tokens';

export function Field({ label, multiline, secureTextEntry, ...props }: TextInputProps & { label: string }) {
  const [showValue, setShowValue] = useState(false);
  return <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    <View style={styles.inputWrapper}>
      <TextInput accessibilityLabel={label} placeholderTextColor={b.muted} multiline={multiline}
        autoCorrect={!secureTextEntry && props.keyboardType !== 'email-address' && props.keyboardType !== 'url'}
        secureTextEntry={!!secureTextEntry && !showValue}
        style={[styles.input, multiline && styles.multiline, secureTextEntry && styles.inputWithToggle]} {...props} />
      {secureTextEntry && <Pressable accessibilityRole="button"
        accessibilityLabel={(showValue ? 'Hide ' : 'Show ') + label.toLowerCase()}
        onPress={() => setShowValue(visible => !visible)} style={styles.visibilityToggle}>
        <Ionicons accessible={false} name={showValue ? 'eye-off-outline' : 'eye-outline'} size={22} color={b.muted} />
      </Pressable>}
    </View>
  </View>;
}

export function Select({ label, value, options, onChange }: {
  label: string; value: string; options: { id: string; name: string }[]; onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const name = options.find(option => option.id === value)?.name || 'Select';
  return <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={label + ', ' + name}
      onPress={() => setOpen(!open)} style={[styles.input, styles.row]}>
      <Text style={styles.value}>{name}</Text>
      <Ionicons accessible={false} name={open ? 'chevron-up' : 'chevron-down'} size={18} color={b.accent} />
    </Pressable>
    {open && <View style={styles.options}>{options.map(option => <Pressable key={option.id}
      accessibilityRole="button" accessibilityState={{ selected: value === option.id }}
      onPress={() => { onChange(option.id); setOpen(false); }} style={[styles.item, styles.row]}>
      <Text style={styles.value}>{option.name}</Text>
      {value === option.id && <Ionicons accessible={false} name="checkmark" size={18} color={b.accent} />}
    </Pressable>)}</View>}
  </View>;
}

export function ChoiceButtons({ label, value, options, onChange }: {
  label: string; value: string; options: { id: string; name: string }[]; onChange: (value: string) => void;
}) {
  return <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.choiceGrid}>
      {options.map(option => {
        const checked = value === option.id;
        return <Pressable key={option.id} accessibilityRole="radio" accessibilityState={{ checked }}
          style={[styles.choice, { flexBasis: options.length === 3 ? '30%' : '46%' }, checked && styles.checkedChoice]}
          onPress={() => onChange(option.id)}>
          <Text style={[styles.choiceLabel, checked && styles.checkedLabel]}>{option.name}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
}

export function DateField({ label, date, time = false, initialTime = '09:00', onChange }: {
  label: string; date: string; time?: boolean; initialTime?: string; onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = time ? date || initialTime : date;
  if (Platform.OS === 'web') return <Field label={label} placeholder={time ? 'HH:MM' : 'YYYY-MM-DD'} value={date} onChangeText={onChange} />;
  // Android's picker uses the device calendar. Read its wall-clock selection
  // before the event builder converts the time to South African time.
  const zone = Platform.OS === 'ios' ? '+02:00' : '';
  const timeZone = Platform.OS === 'ios' ? 'Africa/Johannesburg' : undefined;
  const value = selected ? new Date(time ? '2000-01-01T' + selected + ':00' + zone : selected + 'T12:00:00' + zone) : new Date();
  const display = time ? date || 'Choose time' : date ? eventDateLabel(date) : 'Choose date';
  const format = time
    ? new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={label + ', ' + display} accessibilityState={{ expanded: open }}
      style={[styles.input, styles.row]} onPress={() => {
        if (!open && !date && Platform.OS === 'ios') onChange(format.format(value));
        setOpen(!open);
      }}>
      <Text style={styles.value}>{display}</Text>
      <Ionicons accessible={false} name={time ? 'time-outline' : 'calendar-outline'} size={18} color={b.accent} />
    </Pressable>
    {open && <DateTimePicker mode={time ? 'time' : 'date'} display={Platform.OS === 'ios' ? 'spinner' : 'default'}
      value={value} timeZoneName={timeZone}
      is24Hour locale="en_ZA" themeVariant="light" onDismiss={() => setOpen(false)}
      onValueChange={(_, next) => { onChange(format.format(next)); if (Platform.OS === 'android') setOpen(false); }} />}
  </View>;
}

export function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

const styles = StyleSheet.create({
  field: { gap: 5 },
  label: { color: b.muted, fontSize: 13, fontWeight: '700' },
  value: { flex: 1, color: b.premium, fontSize: 15, fontWeight: '600' },
  input: { minHeight: 48, backgroundColor: b.elevated, borderWidth: 1, borderColor: b.edge, borderRadius: 12,
    paddingHorizontal: 13, paddingVertical: 10, color: b.premium, fontSize: 16 },
  inputWrapper: { position: 'relative' },
  inputWithToggle: { paddingRight: 52 },
  visibilityToggle: { position: 'absolute', right: 2, top: 0, bottom: 0, width: 46,
    alignItems: 'center', justifyContent: 'center' },
  choiceGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { flexGrow: 1, minHeight: 48, paddingHorizontal: 8, paddingVertical: 8, alignItems: 'center',
    justifyContent: 'center', backgroundColor: b.elevated, borderColor: b.edge, borderWidth: 1, borderRadius: 12 },
  checkedChoice: { backgroundColor: b.surface, borderColor: b.accent },
  choiceLabel: { color: b.premium, fontSize: 14, fontWeight: '600', textAlign: 'center' },
  checkedLabel: { color: b.accent, fontWeight: '800' },
  multiline: { minHeight: 100, textAlignVertical: 'top' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  options: { backgroundColor: b.elevated, borderWidth: 1, borderColor: b.edge, borderRadius: 12 },
  item: { minHeight: 44, padding: 12 },
  card: { backgroundColor: b.elevated, borderWidth: 1, borderColor: b.edge, borderRadius: 16, padding: 15, gap: 13 },
});
