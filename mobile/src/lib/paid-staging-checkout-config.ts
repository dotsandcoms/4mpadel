const stagingUrl = 'https://cefmzkwabdqqoagxhekc.supabase.co';

export function isPaidStagingCheckoutBinding(url: string | undefined, eventId: string | undefined): boolean {
  if (url !== stagingUrl || !eventId || !/^[1-9]\d*$/.test(eventId)) return false;
  const id = Number(eventId);
  return id >= 800_000_000 && id < 1_100_000_000;
}
