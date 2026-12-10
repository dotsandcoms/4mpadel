import type { CoachProfile } from './coaches';
import { supabase } from './supabase';

export type OwnCoachProfile = Omit<CoachProfile, 'email'> & { player_id: string };
export type CoachProfileChanges = Partial<Omit<OwnCoachProfile, 'id' | 'player_id' | 'full_name' | 'gallery_photo_paths'>>;

export async function fetchOwnCoachProfile(signal: AbortSignal): Promise<OwnCoachProfile | null> {
  const { data, error } = await supabase.rpc('get_my_coach_profile').abortSignal(signal);
  // The switch is unavailable until the compatible backend migration is installed.
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error) throw error;
  return data;
}

export async function saveOwnCoachProfile(
  id: string,
  changes: CoachProfileChanges,
  photos: { add: string[]; remove: string[] },
): Promise<OwnCoachProfile> {
  const args = { p_coach_id: id, p_changes: changes };
  const { data, error } = await (photos.add.length || photos.remove.length
    ? supabase.rpc('update_my_coach_profile_with_photos', { ...args, p_add: photos.add, p_remove: photos.remove })
    : supabase.rpc('update_my_coach_profile', args));
  if (error) throw error;
  if (!data) throw new Error('Coach profile unavailable');
  return data;
}
