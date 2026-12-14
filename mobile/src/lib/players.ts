import { resolveSapaMainRanking, rankingRows, withSapaMainRanking } from './sapa-main-ranking';
import { supabase } from '@/lib/supabase';
import { publicEventAsset } from './public-event-source';

export type PublicRanking = { org?: string; ranking_id?: number; ranking_participant_id?: number | string; age_group_id?: number; ranking_type?: number; age_group?: string; division?: string; match_type?: string; rank?: string | number; points?: number | string; details?: { name?: string; date?: string; class?: string; event_type?: string; place?: string | number; points?: number | string }[] };
export type DirectoryPlayer = { gender?: string | null; rankedin_id?: string; id: string; name: string; image_url: string | null; nationality?: string | null; home_club: string | null; category: string | null; rank_label: string | null; points: number | null };
export const playerTeamNames = { nox: 'NOX', varlion: 'Varlion', babolat: 'Babolat' } as const;
export type PlayerTeam = keyof typeof playerTeamNames;
export function isPlayerTeam(value: unknown): value is PlayerTeam {
  return typeof value === 'string' && Object.hasOwn(playerTeamNames, value);
}
export type PublicPlayer = DirectoryPlayer & { player_team?: PlayerTeam | null; bio?: string; instagram_link?: string; match_form?: string; nationality?: string; region?: string; racket_brand?: string; court_side?: string | null; playing_hand?: string | null; skill_rating?: number; rankedin_id?: string; rankings: PublicRanking[]; sponsors: string[]; additional_images: string[] };
const columns = 'id::text,name,image_url,nationality,home_club,category,gender,rank_label,points,rankedin_id';
export function stringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === 'string' && !!x.trim());
  if (typeof value !== 'string' || !value.trim()) return [];
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? stringList(parsed) : [value]; }
  catch { return value.split(',').map(x => x.trim()).filter(Boolean); }
}
export function publicRank(value: unknown): string {
  const rank = String(value ?? '').trim().replace(/^#/, '');
  return /^\d+$/.test(rank) && Number(rank) > 0 ? `#${rank}` : 'Unranked';
}
export function playerPoints(value: unknown): string {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return '—';
  return Math.round(Number(value)).toLocaleString('en-ZA');
}
export function sapaMainRanking(player: Pick<PublicPlayer, 'rankings' | 'category' | 'gender'>): PublicRanking | null {
  return (resolveSapaMainRanking(player)?.row as PublicRanking | undefined) ?? null;
}
export function filterPlayers(players: DirectoryPlayer[], search: string, category: string, club: string) {
  const query = search.trim().toLocaleLowerCase();
  return players.filter(p => p.name.toLocaleLowerCase().includes(query) && (!category || p.category === category) && (!club || p.home_club === club));
}
export async function fetchDirectory(team?: PlayerTeam, signal?: AbortSignal): Promise<DirectoryPlayer[]> {
  const players: DirectoryPlayer[] = [];
  for (let from = 0; ; from += 1000) {
    let query = supabase.from('players_public').select(columns).order('name').order('id').range(from, from + 999);
    if (team) query = query.eq('player_team', team);
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query;
    if (error) throw error;
    const rows = data || [];
    players.push(...rows.map(p => ({ ...p, id: String(p.id), name: p.name || 'Player', image_url: publicEventAsset(p.image_url) })));
    if (rows.length < 1000) return players;
  }
}
export async function fetchPublicPlayer(id: string): Promise<PublicPlayer> {
  if (!/^\d+$/.test(id)) throw new Error('Player not found.');
  const profileFields = `${columns},bio,region,racket_brand,court_side,playing_hand,skill_rating,rankings,sponsors,additional_images,instagram_link,match_form` as const;
  const result = await supabase.from('players_public').select(`${profileFields},player_team`).eq('id', id).maybeSingle();
  const response = result.error?.code === '42703'
    ? await supabase.from('players_public').select(profileFields).eq('id', id).maybeSingle()
    : result;
  const { data, error } = response;
  if (error) throw error;
  if (!data) throw new Error('This player profile is no longer available.');
  const team = 'player_team' in data && isPlayerTeam(data.player_team) ? data.player_team : null;
  return {
    ...withSapaMainRanking(data),
    player_team: team,
    id: String(data.id),
    name: data.name || 'Player',
    image_url: publicEventAsset(data.image_url),
    rankings: rankingRows(data.rankings) as PublicRanking[],
    sponsors: stringList(data.sponsors),
    additional_images: stringList(data.additional_images).filter(url => /^https:\/\//i.test(url) && publicEventAsset(url)),
  };
}

export function pointsGain(value: unknown): string {
  const points = playerPoints(value);
  return points === '—' ? points : `${Number(value) > 0 ? '+' : ''}${points} PTS`;
}
export function playerForm(value?: string | null): string[] {
  return String(value || '').toUpperCase().split(/[\s/,]+/).filter(v => v === 'W' || v === 'L').slice(0, 5);
}
export function instagramUrl(value?: string | null): string | null {
  if (!value?.trim()) return null;
  const raw = value.trim();
  if (/^@?[a-zA-Z0-9._]+$/.test(raw)) return `https://www.instagram.com/${raw.replace(/^@/, '')}/`;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!['instagram.com', 'www.instagram.com'].includes(url.hostname.toLowerCase()) || !/^\/[a-zA-Z0-9._]+\/?$/.test(url.pathname)) return null;
    return `https://www.instagram.com${url.pathname}`;
  } catch { return null; }
}
