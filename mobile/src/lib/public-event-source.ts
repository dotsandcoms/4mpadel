// Expo inlines this flag in new builds. Shared web readers may have no process global.
function readPublicEventsSetting() {
  try {
    return process.env.EXPO_PUBLIC_RANKEDIN_EVENTS;
  } catch {
    return undefined;
  }
}

export const rankedInPublicEventsEnabled = readPublicEventsSetting() !== 'false';

export function publicEventAsset(...urls: (string | null | undefined)[]) {
  return urls.find(url => {
    if (!url) return false;
    if (rankedInPublicEventsEnabled) return true;
    try {
      const hostname = new URL(url, 'https://4mpadel.co.za').hostname.replace(/\.+$/, '');
      return !/(?:^|\.)rankedin\.com$|^rankedin[^.]*\.(?:[^.]+\.)*azurefd\.net$|^rankedin\.ladesk\.com$/i.test(hostname);
    } catch {
      return false;
    }
  }) ?? null;
}
