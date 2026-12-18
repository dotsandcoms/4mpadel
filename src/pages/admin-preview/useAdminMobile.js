import { useSyncExternalStore } from 'react';

const query = '(max-width: 820px)';

function subscribe(update) {
  const media = window.matchMedia(query);
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}

export function useAdminMobile() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}
