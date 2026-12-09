const stagingUrl = 'https://cefmzkwabdqqoagxhekc.supabase.co';

export function isPaidStagingCheckoutBinding(url: string | undefined, eventId: string | undefined): boolean {
  if (url !== stagingUrl || !eventId || !/^[1-9]\d*$/.test(eventId)) return false;
  const id = Number(eventId);
  return id >= 800_000_000 && id < 1_100_000_000;
}

export function isCompiledPaidStagingCheckout(): boolean {
  return isPaidStagingCheckoutBinding(
    process.env.EXPO_PUBLIC_SUPABASE_URL,
    process.env.EXPO_PUBLIC_PAID_STAGING_EVENT_ID,
  );
}
