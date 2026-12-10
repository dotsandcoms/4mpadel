import { Image } from 'expo-image';
import { View } from 'react-native';

const logo = require('@/assets/images/sapa-federation.png');

export function SapaEmblem({ size }: { size: number }) {
  // The published square lockup has the ball at x=296, y=128 with a 432px diameter.
  const scale = size / 436;
  return <View pointerEvents="none" accessible={false}
    style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden' }}>
    <Image source={logo} contentFit="fill" accessible={false} style={{
      position: 'absolute', width: 1024 * scale, height: 1024 * scale, left: -294 * scale, top: -126 * scale,
    }} />
  </View>;
}
