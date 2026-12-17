import { Image } from 'expo-image';

export function SapaProTourBadge() {
  return <Image source={require('@/assets/images/events/sapa-pro-tour.svg')}
    accessible accessibilityLabel="SAPA Pro Tour" contentFit="contain" style={{ width: 38, height: 16 }} />;
}
