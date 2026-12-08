import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useGuidedTour } from '@/components/guided-tour';
import { lightBrand as b } from '@/theme/tokens';
import { EventIcon } from './website-ui';

export function EventDetailsDisclosure({ renderSummary, footer, children }: { renderSummary: (toggle: ReactNode) => ReactNode; footer?: ReactNode; children: ReactNode }) {
  const [expanded, setExpanded] = useState(true);
  const showingGuide = useGuidedTour()?.active?.id === 'event';
  const open = expanded || showingGuide;

  const toggle = <Pressable accessibilityRole="button" accessibilityLabel="Event details" accessibilityState={{ expanded: open, disabled: showingGuide }}
    disabled={showingGuide} onPress={() => setExpanded(value => !value)} style={styles.toggle}>
    <EventIcon name={open ? 'chevron.up' : 'chevron.down'} color={b.muted} size={16} />
  </Pressable>;

  return <View style={open ? styles.expanded : styles.collapsed}>
    {renderSummary(toggle)}
    {open && children}
    {footer}
  </View>;
}

const styles = StyleSheet.create({
  toggle: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  expanded: { paddingBottom: 40 },
  collapsed: { paddingBottom: 8 },
});
