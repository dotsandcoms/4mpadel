import { Ionicons } from '@expo/vector-icons';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { PressableScale } from '@/components/pressable-scale';
import { useLogout } from '@/hooks/use-logout';
import type { PendingAction } from '@/lib/home';
import { lightBrand as brand } from '@/theme/tokens';

export function ProfileCompletionPrompt({ onEdit }: { onEdit: () => void }) {
  const { confirmLogout, loggingOut } = useLogout();
  const logoutLabel = loggingOut ? 'Logging out…' : 'Log out';
  return <Modal transparent visible onRequestClose={() => {}}>
    <ScrollView style={s.scrim} contentContainerStyle={s.promptContainer} bounces={false}>
      <View accessibilityViewIsModal style={s.prompt}>
        <View style={s.promptHeading}>
          <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={s.promptIcon}>
            <Ionicons name="person-outline" size={22} color={brand.messagingAction} />
          </View>
          <Text accessibilityRole="header" style={s.promptTitle}>Complete your profile</Text>
        </View>
        <Text style={s.promptBody}>Tell us about yourself and how you play.</Text>
        <View style={s.promptActions}>
          <PressableScale accessibilityRole="button" accessibilityLabel="Complete profile" disabled={loggingOut} onPress={onEdit} style={s.promptPrimary}>
            <Text style={s.promptPrimaryText}>Complete profile</Text>
            <Ionicons name="arrow-forward" size={18} color="#FFFFFF" accessible={false} />
          </PressableScale>
          <PressableScale accessibilityRole="button" accessibilityLabel={logoutLabel} accessibilityState={{ busy: loggingOut }}
            disabled={loggingOut} onPress={confirmLogout} style={s.promptLogout}>
            <Ionicons name="log-out-outline" size={19} color={brand.messagingAction} accessible={false} />
            <Text style={s.promptLogoutText}>{logoutLabel}</Text>
          </PressableScale>
        </View>
      </View>
    </ScrollView>
  </Modal>;
}

export function ProfileCompletionBanner({ missing, onEdit }: { missing: string[]; onEdit: () => void }) {
  if (!missing.length) return null;
  return <Pressable accessibilityRole="button" accessibilityLabel={`Your profile is incomplete. Missing ${missing.join(', ')}. Edit profile`} onPress={onEdit} style={[s.banner, s.profile]}>
    <Ionicons name="person-circle-outline" size={25} color="#27517B" />
    <View style={s.copy}><Text style={s.profileTitle}>Your profile is incomplete</Text><Text style={s.profileDetail}>Add {missing.slice(0, 3).join(', ').toLowerCase()}{missing.length > 3 ? ` and ${missing.length - 3} more details` : ''}.</Text><Text style={s.profileTitle}>Edit profile →</Text></View>
  </Pressable>;
}

export function HomeActionBanner({ actions, onReview, onDismiss }: { actions: PendingAction[]; onReview: () => void; onDismiss: () => void }) {
  if (!actions.length) return null;
  return <View style={s.banner}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${actions.length} pending actions. ${actions[0].title}. Review ${actions.length > 1 ? 'all actions' : 'action'}`} onPress={onReview} style={s.review}>
      <View style={s.copy}><View style={s.heading}><Text style={s.title}>{actions[0].title}</Text>{actions.length > 1 && <View style={s.badge}><Text style={s.badgeText}>+{actions.length - 1} more {actions.length === 2 ? 'action' : 'actions'}</Text></View>}</View><Text numberOfLines={1} style={s.detail}>{actions[0].subtitle}</Text><Text style={s.title}>Review {actions.length > 1 ? 'all ' : ''}→</Text></View>
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="Dismiss action banner until next sign in" onPress={onDismiss} hitSlop={2} style={s.close}><Ionicons name="close" size={20} color="#78521A" /></Pressable>
  </View>;
}
const s = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(13,26,33,0.52)' },
  promptContainer: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  prompt: {
    width: '100%', maxWidth: 380, backgroundColor: brand.elevated, borderRadius: 24,
    padding: 24, paddingBottom: 12, gap: 16,
    boxShadow: '0 8px 28px rgba(13,26,33,0.18)',
  },
  promptHeading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  promptIcon: { width: 42, height: 42, borderRadius: 13, backgroundColor: '#EAF1F8', alignItems: 'center', justifyContent: 'center' },
  promptTitle: { flexShrink: 1, color: brand.premium, fontSize: 21, fontWeight: '800' },
  promptBody: { color: brand.muted, fontSize: 15, lineHeight: 22 },
  promptActions: { gap: 6 },
  promptPrimary: {
    minHeight: 52, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 14,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: brand.messagingAction,
  },
  promptPrimaryText: { flexShrink: 1, color: '#FFFFFF', fontSize: 15, fontWeight: '700', textAlign: 'center' },
  promptLogout: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  promptLogoutText: { flexShrink: 1, color: brand.messagingAction, fontSize: 15, fontWeight: '600', textAlign: 'center' },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, marginBottom: 16, backgroundColor: '#FFF5DD', borderRadius: 12 },
  profile: { backgroundColor: '#EAF1F8', borderWidth: 1, borderColor: '#CFDDEB' },
  review: { flex: 1, minHeight: 52, justifyContent: 'center' }, copy: { flex: 1, gap: 6 },
  heading: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: '#78521A' }, badgeText: { fontSize: 11, lineHeight: 16, fontWeight: '600', color: '#FFF' },
  title: { fontSize: 12, lineHeight: 18, fontWeight: '600', color: '#78521A' }, detail: { fontSize: 11, lineHeight: 16, color: '#78521A' },
  profileTitle: { fontSize: 13, lineHeight: 19, fontWeight: '600', color: '#234B72' }, profileDetail: { fontSize: 12, lineHeight: 18, color: '#355B7B' },
  close: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start' },
});
