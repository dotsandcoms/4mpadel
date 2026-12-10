// Expo inlines this flag in new builds. Shared web readers may have no process global.
function readPublicEventsSetting() {
  try {
    return process.env.EXPO_PUBLIC_RANKEDIN_EVENTS;
  } catch {
    return undefined;
  }
}

export const rankedInPublicEventsEnabled = readPublicEventsSetting() !== 'false';
