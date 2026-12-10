import { useRouter } from 'expo-router';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MenuButton } from '@/components/app-drawer';
import { CoachPortrait } from '@/components/coach-portrait';
import { NotificationBell } from '@/components/home-header';
import { ObserveReady } from '@/components/observe-ready';
import { PressableScale } from '@/components/pressable-scale';
import { useTabScenePadding } from '@/hooks/use-tab-scene-padding';
import type { OwnCoachProfile } from '@/lib/coach-profile-editor';
import { coachVenues } from '@/lib/coaches';

export function CoachProfileTab({ coach }: { coach: OwnCoachProfile }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const tabPad = useTabScenePadding();
  const venues = coachVenues(coach.coaching_location);

  return (
    <View className="flex-1 bg-court-page" style={{ paddingTop: insets.top }}>
      <ObserveReady />
      <View className="h-[52px] flex-row items-center justify-between px-4">
        <Text accessibilityRole="header" className="text-xl font-extrabold text-court-ink">Coach profile</Text>
        <View className="flex-row items-center">
          <NotificationBell label="Notifications" ringing={false} onPress={() => router.push('/notifications')} />
          <MenuButton />
        </View>
      </View>
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: tabPad + 20 }}>
        <View className="rounded-3xl border border-court-edge bg-court-surface p-5">
          <View className="flex-row items-center gap-4">
            <CoachPortrait coach={coach} size={64} />
            <View className="min-w-0 flex-1">
              <Text className="text-xl font-extrabold text-court-ink">{coach.full_name}</Text>
              {coach.city ? <Text className="mt-0.5 text-sm text-court-muted">{coach.city}</Text> : null}
            </View>
          </View>
          {venues.length ? <Text className="mt-4 text-sm font-semibold text-court-accent">{venues.join(' · ')}</Text> : null}
          {coach.bio ? <Text className="mt-3 text-[15px] leading-6 text-court-muted">{coach.bio}</Text> : null}
          <PressableScale
            accessibilityRole="button"
            className="mt-5 min-h-12 items-center justify-center rounded-xl bg-court-accent px-4 py-3"
            onPress={() => router.push('/edit-coach-profile')}>
            <Text className="text-center text-[15px] font-bold text-white">Edit coach profile</Text>
          </PressableScale>
          <PressableScale
            accessibilityRole="button"
            className="mt-2 min-h-12 items-center justify-center rounded-xl bg-court-elevated px-4 py-3"
            onPress={() => router.push({ pathname: '/coaches/[id]', params: { id: coach.id } })}>
            <Text className="text-center text-[15px] font-bold text-court-ink">View public profile</Text>
          </PressableScale>
        </View>
      </ScrollView>
    </View>
  );
}
