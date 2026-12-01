import { Ionicons } from '@expo/vector-icons';
import { SymbolView } from 'expo-symbols';
import { useMemo, useState, type ComponentProps } from 'react';
import {
  ActionSheetIOS,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { lightBrand as brand } from '@/theme/tokens';

import { useFieldColors } from '@/components/field-colors';

export type SelectOption = {
  label: string;
  value: string;
  icon?: ComponentProps<typeof Ionicons>['name'];
  flag?: string;
  group?: string;
  detail?: string;
  amount?: string;
  status?: { label: string; color: string; background: string };
  note?: string;
};
type Option = SelectOption;

type Props = {
  label: string;
  value: string;
  options: Option[];
  placeholder?: string;
  error?: string;
  searchable?: boolean;
  disabled?: boolean;
  valid?: boolean;
  badge?: string;
  compact?: boolean;
  emptyLabel?: string;
  presentation?: 'dialog';
  onChange: (value: string) => void;
};

/** iOS grouped-secondary surface — sits above page black so the sheet reads. */
const SHEET = brand.page;
const ROW = brand.elevated;

/** Uses the platform picker by default. The dialog presentation uses the app's styling. */
export function SelectField({
  label,
  value,
  options,
  placeholder = 'Select',
  error,
  searchable,
  disabled = false,
  valid,
  badge,
  compact = false,
  emptyLabel = 'No matches.',
  presentation,
  onChange,
}: Props) {
  const brand = useFieldColors();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = options.find((o) => o.value === value);
  const invalid = !!error;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => [o.label, o.detail, o.amount, o.status?.label].filter(Boolean).join(' ').toLowerCase().includes(q));
  }, [options, query]);

  function close() {
    setOpen(false);
    setQuery('');
  }

  function choose(next: string) {
    onChange(next);
    close();
  }

  function openPicker() {
    if (disabled) return;
    if (presentation === 'dialog' || searchable) {
      setOpen(true);
      return;
    }
    if (Platform.OS === 'ios') {
      const labels = options.map((o) => (o.value === value ? `${o.label}  ✓` : o.label));
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: label,
          options: [...labels, 'Cancel'],
          cancelButtonIndex: labels.length,
          userInterfaceStyle: 'light',
          tintColor: brand.accent,
        },
        (index) => {
          if (index != null && index < options.length) onChange(options[index].value);
        }
      );
      return;
    }
    setOpen(true);
  }

  return (
    <View className={compact ? undefined : 'mb-3'}>
      {!compact && <Text className="mb-1.5 text-[14px] font-semibold" style={{ color: brand.label }}>
        {label}
      </Text>}
      <Pressable
        disabled={disabled}
        onPress={openPicker}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityValue={{ text: selected?.label ?? placeholder }}
        accessibilityState={{ expanded: open, disabled }}
        className={compact ? 'flex-row items-center rounded-full bg-court-elevated px-3' : 'h-[52px] flex-row items-center rounded-[14px] bg-court-elevated px-3.5'}
        style={{
          gap: 8,
          minHeight: compact ? 44 : undefined,
          borderWidth: compact ? 1 : 2,
          borderColor: invalid ? brand.danger : selected && !compact ? brand.accent : brand.edge,
          opacity: disabled ? 0.5 : 1,
        }}>
        {badge ? (
          <View
            className="mr-2.5 h-7 min-w-7 items-center justify-center rounded-md px-1.5"
            style={{ backgroundColor: brand.soft }}>
            <Text className="text-[11px] font-extrabold" style={{ color: brand.accent }}>
              {badge}
            </Text>
          </View>
        ) : null}
        <Text
          className={compact ? 'shrink text-[13px] font-semibold' : 'flex-1 text-[16px]'}
          style={{ color: selected ? brand.premium : brand.placeholder }}
          numberOfLines={1}>
          {selected?.label ?? placeholder}
        </Text>
        {valid && selected ? (
          <SymbolView
            name={{ ios: 'checkmark', android: 'check', web: 'check' }}
            size={14}
            tintColor={brand.accent}
            accessibilityElementsHidden
          />
        ) : null}
        <SymbolView name="chevron.down" size={13} tintColor={brand.placeholder} />
      </Pressable>
      {error ? (
        <Text className="mt-2 px-1 text-[13px] leading-5 text-court-danger">{error}</Text>
      ) : null}

      {presentation === 'dialog' ? (
        <PickerDialog
          visible={open}
          label={label}
          value={value}
          options={filtered}
          search={searchable ? { query, onQuery: setQuery, emptyLabel } : undefined}
          onClose={close}
          onChoose={choose}
        />
      ) : searchable ? (
        <SearchSheet
          visible={open}
          label={label}
          value={value}
          query={query}
          onQuery={setQuery}
          options={filtered}
          emptyLabel={emptyLabel}
          insetsBottom={insets.bottom}
          onClose={close}
          onChoose={choose}
        />
      ) : Platform.OS !== 'ios' ? (
        <DialogSheet
          visible={open}
          label={label}
          value={value}
          options={options}
          onClose={close}
          onChoose={choose}
        />
      ) : null}
    </View>
  );
}

function PickerSearchInput({ label, query, onQuery }: { label: string; query: string; onQuery: (value: string) => void }) {
  const brand = useFieldColors();
  return (
    <TextInput
      value={query}
      onChangeText={onQuery}
      placeholder="Search"
      placeholderTextColor={brand.placeholder}
      autoCorrect={false}
      autoCapitalize="none"
      accessibilityLabel={`Search ${label}`}
      className="mx-5 mt-2 min-h-12 rounded-[12px] px-4 py-2 text-[16px]"
      style={{ backgroundColor: ROW, color: brand.premium, borderWidth: 2, borderColor: brand.edge }}
      cursorColor={brand.accent}
      selectionColor={brand.selection}
      keyboardAppearance="light"
    />
  );
}

function PickerDialog({ visible, label, value, options, search, onClose, onChoose }: {
  visible: boolean;
  label: string;
  value: string;
  options: Option[];
  search?: { query: string; onQuery: (value: string) => void; emptyLabel: string };
  onClose: () => void;
  onChoose: (value: string) => void;
}) {
  const colors = useFieldColors();
  const insets = useSafeAreaInsets();
  const renderOption = (item: Option) => <OptionRow key={item.value} option={item} active={item.value === value} onPress={() => onChoose(item.value)} />;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={picker.scrim}
      >
        <View style={[picker.center, { paddingTop: Math.max(insets.top, 20), paddingBottom: Math.max(insets.bottom, 20) }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Dismiss ${label} picker`} onPress={onClose} style={StyleSheet.absoluteFill} />
          <View style={[picker.card, search && picker.searchCard]}>
            <Text accessibilityRole="header" style={picker.title}>{label}</Text>
            {search ? <>
              <PickerSearchInput label={label} query={search.query} onQuery={search.onQuery} />
              <FlatList
                data={options}
                keyExtractor={item => item.value}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                style={picker.searchList}
                contentContainerStyle={picker.options}
                ListEmptyComponent={<Text style={{ color: colors.muted, padding: 16 }}>{search.emptyLabel}</Text>}
                renderItem={({ item }) => renderOption(item)}
              />
            </> : <ScrollView style={picker.shortList} contentContainerStyle={picker.options}>
              {options.map(renderOption)}
            </ScrollView>}
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const picker = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(13,26,33,0.52)' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  card: {
    width: '100%', maxWidth: 380, maxHeight: '90%', paddingBottom: 10,
    borderRadius: 24, backgroundColor: ROW, boxShadow: '0 8px 28px rgba(13,26,33,0.18)',
  },
  searchCard: { height: 460 },
  title: {
    paddingHorizontal: 20, paddingTop: 18, paddingBottom: 14, fontSize: 21, fontWeight: '800',
    color: brand.premium, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: brand.edge,
  },
  shortList: { flexGrow: 0, flexShrink: 1 },
  searchList: { flex: 1 },
  options: { paddingTop: 8, paddingHorizontal: 4 },
  optionMark: { width: 30, marginRight: 10, alignItems: 'center', justifyContent: 'center' },
  flag: { fontSize: 20 },
});

function SearchSheet({
  visible,
  label,
  value,
  query,
  onQuery,
  options,
  emptyLabel,
  insetsBottom,
  onClose,
  onChoose,
}: {
  visible: boolean;
  label: string;
  value: string;
  query: string;
  onQuery: (q: string) => void;
  options: Option[];
  emptyLabel: string;
  insetsBottom: number;
  onClose: () => void;
  onChoose: (value: string) => void;
}) {
  const brand = useFieldColors();
  return (
    <Modal
      visible={visible}
      animationType={Platform.OS === 'ios' ? 'none' : 'fade'}
      presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'}
      onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: SHEET }}>
        <View className="flex-row items-center justify-between px-5 pt-4" style={{ minHeight: 52 }}>
          <Text accessibilityRole="header" className="text-[20px] font-extrabold text-court-ink">
            {label}
          </Text>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
            className="h-11 justify-center px-1">
            <Text className="text-[16px] font-semibold" style={{ color: brand.accent }}>
              Done
            </Text>
          </Pressable>
        </View>

        <PickerSearchInput label={label} query={query} onQuery={onQuery} />

        <FlatList
          data={options}
          keyExtractor={(item) => item.value}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: insetsBottom + 16, paddingTop: 8 }}
          ListEmptyComponent={
            <Text className="px-3 py-6 text-[15px]" style={{ color: brand.placeholder }}>
              {emptyLabel}
            </Text>
          }
          renderItem={({ item }) => (
            <OptionRow option={item} active={item.value === value} onPress={() => onChoose(item.value)} />
          )}
        />
      </View>
    </Modal>
  );
}

function DialogSheet({
  visible,
  label,
  value,
  options,
  onClose,
  onChoose,
}: {
  visible: boolean;
  label: string;
  value: string;
  options: Option[];
  onClose: () => void;
  onChoose: (value: string) => void;
}) {
  const brand = useFieldColors();
  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View className="flex-1 items-center justify-center px-6" style={{ backgroundColor: 'rgba(0,0,0,0.62)' }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={onClose} className="absolute inset-0" />
        <View
          className="w-full overflow-hidden"
          style={{
            backgroundColor: SHEET,
            borderRadius: 16,
            maxHeight: '72%',
            borderWidth: 1,
            borderColor: brand.edge,
          }}>
          <Text
            accessibilityRole="header"
            className="px-5 pb-2 pt-5 text-[18px] font-extrabold text-court-ink">
            {label}
          </Text>
          <ScrollView keyboardShouldPersistTaps="handled">
            {options.map((option) => (
              <OptionRow
                key={option.value}
                option={option}
                active={option.value === value}
                onPress={() => onChoose(option.value)}
              />
            ))}
          </ScrollView>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            className="min-h-12 items-center justify-center border-t border-court-edge">
            <Text className="text-[16px] font-semibold" style={{ color: brand.accent }}>
              Cancel
            </Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function OptionRow({
  option,
  active,
  onPress,
}: {
  option: Option;
  active: boolean;
  onPress: () => void;
}) {
  const brand = useFieldColors();
  if (option.status) return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${option.label}, ${option.amount}, ${option.detail}, ${option.status.label}`} accessibilityState={{ selected: active }}>
      <View style={{ marginHorizontal: 8, marginBottom: 10, padding: 15, backgroundColor: active ? brand.soft : brand.elevated, borderRadius: 16, borderWidth: 1, borderColor: active ? brand.accent : brand.edge }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
          <Text style={{ flex: 1, color: brand.premium, fontSize: 14, lineHeight: 20, fontWeight: '700' }}>{option.label}</Text>
          <Text style={{ color: brand.premium, fontSize: 14, lineHeight: 20, fontWeight: '700' }}>{option.amount}</Text>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 10 }}>
          <Text style={{ color: brand.muted, fontSize: 12 }}>{option.detail}</Text>
          <View style={{ backgroundColor: option.status.background, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 }}><Text style={{ color: option.status.color, fontSize: 11, fontWeight: '700' }}>{option.status.label}</Text></View>
          {active && <View style={{ marginLeft: 'auto' }}><SymbolView name={{ ios: 'checkmark', android: 'check', web: 'check' }} size={16} tintColor={brand.accent} /></View>}
        </View>
      </View>
    </Pressable>
  );
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={option.label}
      accessibilityState={{ selected: active }}
      className="mx-2 mb-1 min-h-12 flex-row items-center rounded-xl px-3"
      style={{ backgroundColor: active ? brand.soft : 'transparent' }}>
      {option.icon || option.flag ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={picker.optionMark}>
          {option.icon ? <Ionicons name={option.icon} size={20} color={brand.accent} /> : <Text style={picker.flag}>{option.flag}</Text>}
        </View>
      ) : null}
      <Text
        className="flex-1 text-[16px]"
        style={{
          color: active ? brand.accent : brand.premium,
          fontWeight: active ? '700' : '500',
        }}>
        {option.label}
      </Text>
      {active ? (
        <SymbolView
          name={{ ios: 'checkmark', android: 'check', web: 'check' }}
          size={16}
          tintColor={brand.accent}
          accessibilityElementsHidden
        />
      ) : null}
    </Pressable>
  );
}
